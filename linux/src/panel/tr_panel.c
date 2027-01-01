#include "tr_panel.h"

#include "apps/tr_apps_x11.h"
#include "cli/tr_cli.h"
#include "tr_json.h"
#include "tr_panel_browser.h"
#include "tr_proc.h"

#include <ctype.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

static bool str_contains_icase(const char *hay, const char *needle) {
    if (!hay || !needle || !needle[0]) return false;
    size_t nlen = strlen(needle);
    for (const char *p = hay; *p; ++p) {
        size_t i = 0;
        while (i < nlen && p[i] &&
               tolower((unsigned char)p[i]) == tolower((unsigned char)needle[i])) {
            ++i;
        }
        if (i == nlen) return true;
    }
    return false;
}

static bool window_matches_browser(const tr_app_window_t *w, const char *default_desktop,
                                   const char *target) {
    if (!w) return false;
    if (target && target[0] && str_contains_icase(w->app_id, target)) return true;
    if (default_desktop && default_desktop[0]) {
        char base[128];
        snprintf(base, sizeof(base), "%s", default_desktop);
        base[strcspn(base, "\r\n")] = '\0';
        size_t len = strlen(base);
        if (len > 8 && strcmp(base + len - 8, ".desktop") == 0) base[len - 8] = '\0';
        if (base[0] && str_contains_icase(w->app_id, base)) return true;
        char *sep = strchr(base, '_');
        if (sep) {
            *sep = '\0';
            if (base[0] && str_contains_icase(w->app_id, base)) return true;
        }
    }
    return str_contains_icase(w->app_id, "firefox") ||
           str_contains_icase(w->app_id, "chrome") ||
           str_contains_icase(w->app_id, "chromium") ||
           str_contains_icase(w->app_id, "brave") ||
           str_contains_icase(w->app_id, "edge");
}

static void focus_panel_browser_x11(const tr_app_window_t *before, int nb,
                                    const char *default_desktop, const char *target) {
    if (!tr_apps_x11_available()) return;
    tr_app_window_t *now = calloc(TR_APPS_MAX_WINDOWS, sizeof(*now));
    if (!now) return;

    char fallback_id[64] = "";
    for (int step = 0; step < 15; ++step) {
        struct timespec wait = { .tv_nsec = 100000000L };
        nanosleep(&wait, NULL);
        int nn = tr_apps_x11_list_windows(now, TR_APPS_MAX_WINDOWS);
        if (nn <= 0) continue;

        /* 1. Prefer a newly created window (e.g. --app mode or first browser window). */
        for (int i = 0; i < nn; ++i) {
            bool existed = false;
            for (int j = 0; j < nb; ++j) {
                if (strcmp(before[j].id, now[i].id) == 0) {
                    existed = true;
                    break;
                }
            }
            if (!existed) {
                tr_apps_x11_focus_window(now[i].id);
                free(now);
                return;
            }
        }

        /* 2. Existing browser window that opened a tab for RemoteApp. */
        for (int i = 0; i < nn; ++i) {
            if (!window_matches_browser(&now[i], default_desktop, target)) continue;
            if (!fallback_id[0]) snprintf(fallback_id, sizeof(fallback_id), "%s", now[i].id);
            if (str_contains_icase(now[i].title, "RemoteApp")) {
                tr_apps_x11_focus_window(now[i].id);
                free(now);
                return;
            }
        }

        if (step >= 3 && fallback_id[0]) {
            tr_apps_x11_focus_window(fallback_id);
            free(now);
            return;
        }
    }

    if (fallback_id[0]) tr_apps_x11_focus_window(fallback_id);
    free(now);
}

static bool find_bin_in_path_cb(const char *cmd, void *ctx) {
    (void)ctx;
    return tr_proc_find_in_path(cmd);
}

static bool has_flatpak_app_cb(const char *app_id, void *ctx) {
    (void)ctx;
    return tr_panel_flatpak_app_installed(app_id);
}

static bool fetch_ticket(uint16_t port, char *out, size_t cap, bool *running) {
    int status = 0;
    char *body = NULL;
    size_t len = 0;
    tr_cli_http_err_t err = tr_cli_local_http(port, "POST", "/api/ticket", "{}", 2000, &status, &body, &len);
    *running = err != TR_CLI_HTTP_NOT_RUNNING;
    bool ok = false;
    if (err == TR_CLI_HTTP_OK && status == 200) {
        tr_jv_t *root = tr_json_parse(body, len);
        const char *ticket = tr_jv_str(tr_jv_get(root, "ticket"), NULL);
        if (ticket && ticket[0]) {
            snprintf(out, cap, "%s", ticket);
            ok = true;
        }
        tr_json_free(root);
    }
    free(body);
    return ok;
}

/* A browser window without tabs when one is installed, otherwise the default browser. */
static bool open_window(const char *url) {
    char app_arg[256];
    snprintf(app_arg, sizeof(app_arg), "--app=%s", url);
    const char *size_arg = "--window-size=540,720";

    char *default_desktop = NULL;
    if (tr_proc_find_in_path("xdg-settings")) {
        const char *argv[] = { "xdg-settings", "get", "default-web-browser", NULL };
        int exit_code = -1;
        if (tr_proc_capture(argv, 500, 256, false, &default_desktop, NULL, &exit_code) != 0 || exit_code != 0) {
            free(default_desktop);
            default_desktop = NULL;
        }
    }
    tr_panel_browser_choice_t choice =
        tr_panel_select_app_mode_browser(default_desktop, find_bin_in_path_cb, has_flatpak_app_cb, NULL);

    tr_app_window_t *before = NULL;
    int nb = 0;
    if (tr_apps_x11_available()) {
        before = calloc(TR_APPS_MAX_WINDOWS, sizeof(*before));
        if (before) nb = tr_apps_x11_list_windows(before, TR_APPS_MAX_WINDOWS);
        if (nb < 0) nb = 0;
    }

    bool ok = false;
    if (choice.kind == TR_PANEL_BROWSER_FLATPAK && choice.target) {
        const char *argv[] = { "flatpak", "run", choice.target, app_arg, size_arg, NULL };
        ok = tr_proc_spawn_detached(argv, NULL) == 0;
    } else if (choice.kind == TR_PANEL_BROWSER_NATIVE && choice.target) {
        const char *argv[] = { choice.target, app_arg, size_arg, NULL };
        ok = tr_proc_spawn_detached(argv, NULL) == 0;
    } else {
        const char *argv[] = { "xdg-open", url, NULL };
        ok = tr_proc_spawn_detached(argv, NULL) == 0;
    }

    if (ok && before) {
        focus_panel_browser_x11(before, nb, default_desktop, choice.target);
    }
    free(before);
    free(default_desktop);
    return ok;
}

int tr_panel_run(uint16_t host_port) {
    char ticket[80] = {0};
    bool running = false;
    if (!fetch_ticket(host_port, ticket, sizeof(ticket), &running) && !running) {
        if (tr_cli_cmd_start(0, NULL) != 0) {
            const char *argv[] = { "/proc/self/exe", "up", NULL };
            (void)tr_proc_spawn_detached(argv, NULL);
        }
        for (int i = 0; i < 40 && !ticket[0]; ++i) {
            struct timespec wait = { .tv_nsec = 200000000L };
            nanosleep(&wait, NULL);
            (void)fetch_ticket(host_port, ticket, sizeof(ticket), &running);
        }
    }
    if (!ticket[0]) return tr_cli_fail("The RemoteApp host did not answer. Run 'remoteapp status' for details.");

    /* The ticket works once, for 20 seconds, so the command line of the browser reveals nothing useful. */
    char url[200];
    snprintf(url, sizeof(url), "http://127.0.0.1:%u/host.html#t=%s", (unsigned)host_port, ticket);
    if (!open_window(url)) return tr_cli_fail("No browser found to show the RemoteApp window.");
    return 0;
}
