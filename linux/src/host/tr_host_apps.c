#include "tr_host_internal.h"
#include "apps/tr_apps.h"

#include <ctype.h>
#include <dirent.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

enum { WATCH_MS = 300, WATCH_SLICE_MS = 30, LOCK_EVERY = 7 };

/* The client maps pointer coordinates itself, so it needs the window as a fraction of its display. */
static void rect_to_json(const tr_app_window_t *w, char *out, size_t cap) {
    snprintf(out, cap, "{\"id\":\"%s\",\"displayId\":\"%s\",\"x\":%.6f,\"y\":%.6f,\"w\":%.6f,\"h\":%.6f}",
             w->id, w->output,
             (double)w->region.x / w->output_w, (double)w->region.y / w->output_h,
             (double)w->region.w / w->output_w, (double)w->region.h / w->output_h);
}

int tr_host_window_open(const char *window_id, char *display_id, size_t cap, int region[4],
                        char *rect_json, size_t rect_cap) {
    tr_app_window_t w;
    /* Focusing can move the window or switch workspaces, so resolve the position afterwards. */
    if (tr_apps_focus_window(window_id) != 0 || !tr_apps_find_window(window_id, &w)) return -1;
    if (strpbrk(w.output, "\"\\")) return -1;
    snprintf(display_id, cap, "%s", w.output);
    region[0] = w.region.x;
    region[1] = w.region.y;
    region[2] = w.region.w;
    region[3] = w.region.h;
    rect_to_json(&w, rect_json, rect_cap);
    return 0;
}

bool tr_host_screen_locker_running(void) {
    static const char *const names[] = {"swaylock", "hyprlock", "gtklock", "waylock"};
    DIR *proc = opendir("/proc");
    if (!proc) return false;
    bool running = false;
    for (struct dirent *ent; !running && (ent = readdir(proc)) != NULL;) {
        if (!isdigit((unsigned char)ent->d_name[0])) continue;
        char path[64], comm[32] = "";
        snprintf(path, sizeof(path), "/proc/%.20s/comm", ent->d_name);
        struct stat st;
        if (stat(path, &st) != 0 || st.st_uid != getuid()) continue;
        FILE *f = fopen(path, "r");
        if (!f) continue;
        if (fgets(comm, sizeof(comm), f)) {
            comm[strcspn(comm, "\n")] = '\0';
            for (size_t i = 0; i < sizeof(names) / sizeof(names[0]); ++i)
                if (strcmp(comm, names[i]) == 0) running = true;
        }
        fclose(f);
    }
    closedir(proc);
    return running;
}

static void *watch_window(void *arg) {
    tr_session_t *s = arg;
    bool locked = false;
    unsigned round = 0;
    while (!atomic_load(&s->tearing_down)) {
        for (int ms = 0; ms < WATCH_MS && !atomic_load(&s->tearing_down); ms += WATCH_SLICE_MS)
            usleep(WATCH_SLICE_MS * 1000);
        /* A viewer of a single window cannot see the lock screen, so tell it. */
        if (round++ % LOCK_EVERY == 0 && !atomic_load(&s->paused)) {
            bool now = tr_host_screen_locker_running();
            if (now != locked && s->rtc) {
                const char *text = now ? "screen-locked" : "screen-unlocked";
                tailrtc_send_datachannel(s->rtc, text, strlen(text));
            }
            locked = now;
        }
        char id[sizeof(s->window_id)];
        pthread_mutex_lock(&s->media_mu);
        snprintf(id, sizeof(id), "%s", s->window_id);
        pthread_mutex_unlock(&s->media_mu);
        if (!id[0] || atomic_load(&s->paused) || atomic_load(&s->tearing_down)) continue;

        tr_app_window_t w;
        char rect[sizeof(s->window_rect)] = "", msg[sizeof(rect) + 32] = "";
        bool found = tr_apps_find_window(id, &w);
        if (found) rect_to_json(&w, rect, sizeof(rect));
        pthread_mutex_lock(&s->media_mu);
        if (strcmp(s->window_id, id) == 0) {
            if (!found) {
                s->window_id[0] = '\0';
                atomic_store(&s->paused, true); /* never fall through to the whole desktop */
                snprintf(msg, sizeof(msg), "window-closed:%s", id);
            } else if (strcmp(s->window_rect, rect) != 0 && strcmp(s->display_id, w.output) == 0) {
                snprintf(s->window_rect, sizeof(s->window_rect), "%s", rect);
                tr_capture_set_region(s->cap, w.region.x, w.region.y, w.region.w, w.region.h);
                snprintf(msg, sizeof(msg), "window-rect:%s", rect);
            }
        }
        pthread_mutex_unlock(&s->media_mu);
        if (msg[0] && s->rtc) tailrtc_send_datachannel(s->rtc, msg, strlen(msg));
    }
    return NULL;
}

void tr_host_window_watch(tr_session_t *s) {
    if (s->window_thread_started) return;
    s->window_thread_started = pthread_create(&s->window_thread, NULL, watch_window, s) == 0;
}

void tr_host_window_stop(tr_session_t *s) {
    if (!s->window_thread_started) return;
    pthread_join(s->window_thread, NULL);
    s->window_thread_started = false;
}

static void send_icon(tailhttp_conn_t *conn, const tailhttp_req_t *req) {
    char id[256] = "", path[4096 + 400];
    if (!tailhttp_query_param(req, "id", id, sizeof(id)) || !tr_apps_icon_path(id, path, sizeof(path))) {
        tailhttp_send_error(conn, 404, "Icon not found", NULL, false);
        return;
    }
    const char *dot = strrchr(path, '.');
    /* An SVG opened directly must not run scripts on this origin. */
    tailhttp_send_file(conn, path, dot && strcasecmp(dot, ".svg") == 0 ? "image/svg+xml" : "image/png",
                       "Cache-Control: private, max-age=86400\r\nContent-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; sandbox\r\n");
}

void tr_host_handle_apps(tr_host_t *host, tailhttp_conn_t *conn, const tailhttp_req_t *req) {
    (void)host;
    bool get = strcmp(req->method, "GET") == 0;
    if (get && strcmp(req->path, "/api/apps") == 0) {
        size_t len = 0;
        char *json = tr_apps_json(&len);
        if (json) tailhttp_send_json(conn, 200, json, len, NULL);
        else tailhttp_send_error(conn, 500, "Could not list applications", NULL, false);
        free(json);
        return;
    }
    if (get && strcmp(req->path, "/api/apps/icon") == 0) {
        send_icon(conn, req);
        return;
    }
    if (strcmp(req->method, "POST") == 0 && strcmp(req->path, "/api/apps/launch") == 0) {
        tr_jv_t *body = tr_json_parse(req->body ? req->body : "", req->body_len);
        char window[64] = "";
        int rc = tr_apps_launch(tr_jv_str(tr_jv_get(body, "id"), ""), window, sizeof(window));
        tr_json_free(body);
        if (rc == 0 && window[0]) {
            char out[96];
            int n = snprintf(out, sizeof(out), "{\"windowId\":\"%s\"}", window);
            tailhttp_send_json(conn, 200, out, (size_t)n, NULL);
        } else if (rc == -2) {
            tailhttp_send_error(conn, 404, "Application not found", NULL, false);
        } else {
            tailhttp_send_error(conn, 504, "The application did not open a window", "launch-timeout", false);
        }
        return;
    }
    if (strcmp(req->method, "POST") == 0 && strcmp(req->path, "/api/apps/close") == 0) {
        tr_jv_t *body = tr_json_parse(req->body ? req->body : "", req->body_len);
        char id[64];
        snprintf(id, sizeof(id), "%s", tr_jv_str(tr_jv_get(body, "id"), ""));
        tr_json_free(body);
        tr_app_window_t window;
        if (!tr_apps_find_window(id, &window) || tr_apps_close_window(id) != 0) {
            tailhttp_send_error(conn, 404, "Window not found", NULL, false);
            return;
        }
        /* It stays open when the application asks about unsaved work. */
        bool open = true;
        for (int i = 0; i < 15 && open; ++i) {
            usleep(200 * 1000);
            open = tr_apps_find_window(id, &window);
        }
        const char *out = open ? "{\"closed\":false}" : "{\"closed\":true}";
        tailhttp_send_json(conn, 200, out, strlen(out), NULL);
        return;
    }
    tailhttp_send_error(conn, 404, "Not found", NULL, false);
}
