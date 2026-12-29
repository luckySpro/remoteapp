#include "tr_apps.h"
#include "tr_proc.h"

#include <ctype.h>
#include <dirent.h>
#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <sys/stat.h>
#include <unistd.h>

enum { MAX_ENTRIES = 512, LAUNCH_WAIT_MS = 10000, LAUNCH_POLL_MS = 60 };

typedef struct {
    char file[128]; /* "foot.desktop" */
    char name[128];
    char exec[512];
    char icon[256];
    char wm_class[128];
} entry_t;

static bool read_entry(const char *path, entry_t *e) {
    FILE *f = fopen(path, "re");
    if (!f) return false;
    char line[1024], local_name[128] = "";
    const char *lang = getenv("LANG");
    char key_full[32] = "", key_short[32] = "";
    if (lang && lang[0]) {
        snprintf(key_full, sizeof(key_full), "Name[%.*s]", (int)strcspn(lang, ".@"), lang);
        snprintf(key_short, sizeof(key_short), "Name[%.*s]", (int)strcspn(lang, "_.@"), lang);
    }
    bool in_main = false, is_app = false, hidden = false;
    while (fgets(line, sizeof(line), f)) {
        line[strcspn(line, "\r\n")] = '\0';
        if (line[0] == '[') {
            if (in_main) break;
            in_main = strcmp(line, "[Desktop Entry]") == 0;
            continue;
        }
        char *eq = in_main ? strchr(line, '=') : NULL;
        if (!eq) continue;
        *eq = '\0';
        char *key = line, *val = eq + 1;
        for (char *end = eq; end > key && end[-1] == ' ';) *--end = '\0';
        while (*val == ' ') ++val;
        if (strcmp(key, "Name") == 0) snprintf(e->name, sizeof(e->name), "%s", val);
        else if (key_full[0] && (strcmp(key, key_full) == 0 || strcmp(key, key_short) == 0))
            snprintf(local_name, sizeof(local_name), "%s", val);
        else if (strcmp(key, "Exec") == 0) snprintf(e->exec, sizeof(e->exec), "%s", val);
        else if (strcmp(key, "Icon") == 0) snprintf(e->icon, sizeof(e->icon), "%s", val);
        else if (strcmp(key, "StartupWMClass") == 0) snprintf(e->wm_class, sizeof(e->wm_class), "%s", val);
        else if (strcmp(key, "Type") == 0) is_app = strcmp(val, "Application") == 0;
        else if (strcmp(key, "NoDisplay") == 0 || strcmp(key, "Hidden") == 0 || strcmp(key, "Terminal") == 0)
            hidden = hidden || strcmp(val, "true") == 0;
    }
    fclose(f);
    if (local_name[0]) snprintf(e->name, sizeof(e->name), "%s", local_name);
    return is_app && !hidden && e->name[0] && e->exec[0];
}

/* XDG data directories, most specific first. */
static int data_dirs(char dirs[][PATH_MAX], int max) {
    int n = 0;
    const char *home = getenv("HOME"), *data_home = getenv("XDG_DATA_HOME"), *list = getenv("XDG_DATA_DIRS");
    if (data_home && data_home[0]) snprintf(dirs[n++], PATH_MAX, "%s", data_home);
    else if (home && home[0]) snprintf(dirs[n++], PATH_MAX, "%s/.local/share", home);
    if (!list || !list[0]) list = "/usr/local/share:/usr/share:/var/lib/flatpak/exports/share:/var/lib/snapd/desktop";
    while (*list && n < max) {
        size_t len = strcspn(list, ":");
        if (len > 0 && len < PATH_MAX) snprintf(dirs[n++], PATH_MAX, "%.*s", (int)len, list);
        list += len + (list[len] == ':');
    }
    return n;
}

static int by_name(const void *a, const void *b) {
    return strcasecmp(((const entry_t *)a)->name, ((const entry_t *)b)->name);
}

static int load_entries(entry_t *out, int max) {
    char (*dirs)[PATH_MAX] = calloc(16, PATH_MAX);
    if (!dirs) return 0;
    int nd = data_dirs(dirs, 16), n = 0;
    for (int d = 0; d < nd; ++d) {
        char path[PATH_MAX + 300];
        snprintf(path, sizeof(path), "%s/applications", dirs[d]);
        DIR *dir = opendir(path);
        if (!dir) continue;
        struct dirent *de;
        while (n < max && (de = readdir(dir)) != NULL) {
            size_t len = strlen(de->d_name);
            if (len < 9 || len >= sizeof(out->file) || strcmp(de->d_name + len - 8, ".desktop") != 0) continue;
            bool seen = false;
            for (int i = 0; i < n && !seen; ++i) seen = strcmp(out[i].file, de->d_name) == 0;
            if (seen) continue;
            entry_t e = {0};
            snprintf(e.file, sizeof(e.file), "%s", de->d_name);
            snprintf(path, sizeof(path), "%s/applications/%s", dirs[d], de->d_name);
            if (read_entry(path, &e)) out[n++] = e;
        }
        closedir(dir);
    }
    free(dirs);
    qsort(out, (size_t)n, sizeof(*out), by_name);
    return n;
}

static const entry_t *entry_for_window(const entry_t *entries, int n, const char *app_id) {
    if (!app_id[0]) return NULL;
    size_t len = strlen(app_id);
    for (int i = 0; i < n; ++i)
        if (strcasecmp(entries[i].wm_class, app_id) == 0 ||
            (strncasecmp(entries[i].file, app_id, len) == 0 && strcmp(entries[i].file + len, ".desktop") == 0))
            return &entries[i];
    return NULL;
}

char *tr_apps_json(size_t *out_len) {
    tr_app_window_t *wins = calloc(TR_APPS_MAX_WINDOWS, sizeof(*wins));
    entry_t *entries = calloc(MAX_ENTRIES, sizeof(*entries));
    if (!wins || !entries) {
        free(wins);
        free(entries);
        return NULL;
    }
    int nw = tr_apps_list_windows(wins, TR_APPS_MAX_WINDOWS);
    int ne = nw >= 0 ? load_entries(entries, MAX_ENTRIES) : 0;
    tr_jb_t jb;
    tr_jb_init(&jb, 8192);
    tr_jb_obj_begin(&jb);
    tr_jb_kv_bool(&jb, "supported", nw >= 0);
    tr_jb_kv_bool(&jb, "thumbnails", false);
    tr_jb_kv_arr_begin(&jb, "windows");
    for (int i = 0; i < nw; ++i) {
        const entry_t *e = entry_for_window(entries, ne, wins[i].app_id);
        char app[160];
        if (e) snprintf(app, sizeof(app), "app:%s", e->file);
        else snprintf(app, sizeof(app), "%s", wins[i].app_id);
        tr_jb_obj_begin(&jb);
        tr_jb_kv_str(&jb, "id", wins[i].id);
        tr_jb_kv_str(&jb, "appId", app);
        tr_jb_kv_str(&jb, "app", e ? e->name : wins[i].app_id);
        tr_jb_kv_str(&jb, "title", wins[i].title);
        tr_jb_kv_int(&jb, "width", wins[i].region.w);
        tr_jb_kv_int(&jb, "height", wins[i].region.h);
        tr_jb_kv_bool(&jb, "focused", wins[i].focused);
        tr_jb_obj_end(&jb);
    }
    tr_jb_arr_end(&jb);
    tr_jb_kv_arr_begin(&jb, "apps");
    for (int i = 0; i < ne; ++i) {
        char id[160];
        snprintf(id, sizeof(id), "app:%s", entries[i].file);
        tr_jb_obj_begin(&jb);
        tr_jb_kv_str(&jb, "id", id);
        tr_jb_kv_str(&jb, "name", entries[i].name);
        tr_jb_obj_end(&jb);
    }
    tr_jb_arr_end(&jb);
    tr_jb_obj_end(&jb);
    free(wins);
    free(entries);
    return tr_jb_take(&jb, out_len);
}

int tr_apps_split_exec(const char *exec, char *buf, size_t cap, const char **argv, int max_args) {
    int argc = 0;
    size_t o = 0;
    const char *p = exec;
    while (*p) {
        while (*p == ' ' || *p == '\t') ++p;
        if (!*p) break;
        size_t start = o;
        bool quoted = false, any = false;
        for (; *p && (quoted || (*p != ' ' && *p != '\t')); ++p) {
            char c = *p;
            if (c == '"') { quoted = !quoted; any = true; continue; }
            if (c == '\\' && p[1]) c = *++p;
            else if (c == '%' && p[1]) {
                if (*++p != '%') continue; /* %f %U %i … carry files we do not have */
                c = '%';
            }
            if (o + 1 >= cap) return -1;
            buf[o++] = c;
            any = true;
        }
        if (quoted) return -1;
        if (!any) continue;
        if (o + 1 >= cap || argc + 1 >= max_args) return -1;
        buf[o++] = '\0';
        argv[argc++] = buf + start;
    }
    argv[argc] = NULL;
    return argc;
}

static bool find_entry(const char *id, entry_t *out) {
    if (!id || !id[0]) return false;
    entry_t *entries = calloc(MAX_ENTRIES, sizeof(*entries));
    if (!entries) return false;
    int n = load_entries(entries, MAX_ENTRIES);
    const entry_t *hit = NULL;
    if (strncmp(id, "app:", 4) == 0) {
        for (int i = 0; i < n && !hit; ++i)
            if (strcmp(entries[i].file, id + 4) == 0) hit = &entries[i];
    } else {
        hit = entry_for_window(entries, n, id);
    }
    if (hit) *out = *hit;
    free(entries);
    return hit != NULL;
}

int tr_apps_launch(const char *id, char *window_id, size_t cap) {
    entry_t e;
    if (!id || strncmp(id, "app:", 4) != 0 || !find_entry(id, &e)) return -2;
    char buf[1024];
    const char *argv[32];
    if (tr_apps_split_exec(e.exec, buf, sizeof(buf), argv, 32) <= 0) return -1;
    tr_app_window_t *before = calloc(TR_APPS_MAX_WINDOWS, sizeof(*before));
    tr_app_window_t *now = calloc(TR_APPS_MAX_WINDOWS, sizeof(*now));
    int rc = -1;
    if (before && now) {
        int nb = tr_apps_list_windows(before, TR_APPS_MAX_WINDOWS);
        if (tr_proc_spawn_detached(argv, NULL) == 0) {
            window_id[0] = '\0';
            rc = 0;
            for (int waited = 0; waited < LAUNCH_WAIT_MS && !window_id[0]; waited += LAUNCH_POLL_MS) {
                usleep(LAUNCH_POLL_MS * 1000);
                int nn = tr_apps_list_windows(now, TR_APPS_MAX_WINDOWS);
                for (int i = 0; i < nn && !window_id[0]; ++i) {
                    bool old = false;
                    for (int j = 0; j < nb && !old; ++j) old = strcmp(before[j].id, now[i].id) == 0;
                    if (!old) snprintf(window_id, cap, "%s", now[i].id);
                }
            }
        }
    }
    free(before);
    free(now);
    return rc;
}

static bool is_file(const char *path) {
    struct stat st;
    return stat(path, &st) == 0 && S_ISREG(st.st_mode);
}

bool tr_apps_icon_path(const char *id, char *out, size_t cap) {
    entry_t e;
    if (!find_entry(id, &e) || !e.icon[0]) return false;
    if (e.icon[0] == '/') {
        const char *dot = strrchr(e.icon, '.');
        if (!dot || (strcasecmp(dot, ".png") != 0 && strcasecmp(dot, ".svg") != 0)) return false;
        snprintf(out, cap, "%s", e.icon);
        return is_file(out);
    }
    if (strchr(e.icon, '/')) return false;
    static const char *const places[] = {
        "icons/hicolor/128x128/apps/%s.png", "icons/hicolor/96x96/apps/%s.png",
        "icons/hicolor/scalable/apps/%s.svg", "icons/hicolor/256x256/apps/%s.png",
        "icons/hicolor/64x64/apps/%s.png", "icons/hicolor/48x48/apps/%s.png",
        "icons/Adwaita/scalable/apps/%s.svg", "icons/breeze/apps/48/%s.svg",
        "pixmaps/%s.png", "pixmaps/%s.svg",
    };
    char (*dirs)[PATH_MAX] = calloc(16, PATH_MAX);
    if (!dirs) return false;
    int nd = data_dirs(dirs, 16);
    bool found = false;
    for (size_t p = 0; p < sizeof(places) / sizeof(places[0]) && !found; ++p) {
        char rel[400];
#pragma GCC diagnostic push
#pragma GCC diagnostic ignored "-Wformat-nonliteral"
        snprintf(rel, sizeof(rel), places[p], e.icon);
#pragma GCC diagnostic pop
        for (int d = 0; d < nd && !found; ++d) {
            snprintf(out, cap, "%s/%s", dirs[d], rel);
            found = is_file(out);
        }
    }
    free(dirs);
    return found;
}
