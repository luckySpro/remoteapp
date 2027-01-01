#include "tr_apps.h"
#include "tr_apps_x11.h"
#include "util/tr_hypr.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

enum { IPC_TIMEOUT_MS = 2000, IPC_MAX_BYTES = 4 * 1024 * 1024 };

static bool env_set(const char *name) {
    const char *v = getenv(name);
    return v && v[0];
}

static bool on_hypr(void) { return env_set("HYPRLAND_INSTANCE_SIGNATURE"); }
static bool on_sway(void) { return !on_hypr() && env_set("SWAYSOCK"); }
static bool on_x11(void) { return !on_hypr() && !on_sway() && tr_apps_x11_available(); }

bool tr_apps_supported(void) { return on_hypr() || on_sway() || on_x11(); }

/* Ids are interpolated into compositor commands, so only hex digits may follow the prefix. */
bool tr_apps_is_window_id(const char *id) {
    if (!id || strncmp(id, "win:", 4) != 0) return false;
    size_t n = strspn(id + 4, "0123456789abcdef");
    return n > 0 && n <= 20 && id[4 + n] == '\0';
}

static bool clip_region(tr_app_window_t *w) {
    tr_region_t *r = &w->region;
    int right = r->x + r->w, bottom = r->y + r->h;
    if (r->x < 0) r->x = 0;
    if (r->y < 0) r->y = 0;
    if (right > w->output_w) right = w->output_w;
    if (bottom > w->output_h) bottom = w->output_h;
    r->w = right - r->x;
    r->h = bottom - r->y;
    return r->w >= 16 && r->h >= 16;
}

static int json_int(const tr_jv_t *obj, const char *key) {
    return (int)tr_jv_i64(tr_jv_get(obj, key), 0);
}

static int walk_sway(const tr_jv_t *node, const tr_jv_t *output, tr_app_window_t *out, int n, int max_out) {
    if (!tr_jv_is_obj(node) || n >= max_out) return n;
    const char *type = tr_jv_str(tr_jv_get(node, "type"), "");
    if (strcmp(type, "output") == 0) {
        if (strcmp(tr_jv_str(tr_jv_get(node, "name"), ""), "__i3") == 0) return n; /* scratchpad */
        output = node;
    }
    const tr_jv_t *pid = tr_jv_get(node, "pid");
    if (output && tr_jv_is_num(pid) &&
        (strcmp(type, "con") == 0 || strcmp(type, "floating_con") == 0)) {
        tr_app_window_t *w = &out[n];
        memset(w, 0, sizeof(*w));
        const tr_jv_t *rect = tr_jv_get(node, "rect"), *orect = tr_jv_get(output, "rect");
        const char *app = tr_jv_str(tr_jv_get(node, "app_id"), "");
        if (!app[0]) app = tr_jv_str(tr_jv_get(tr_jv_get(node, "window_properties"), "class"), "");
        snprintf(w->id, sizeof(w->id), "win:%llx", (unsigned long long)tr_jv_i64(tr_jv_get(node, "id"), 0));
        snprintf(w->app_id, sizeof(w->app_id), "%s", app);
        snprintf(w->title, sizeof(w->title), "%s", tr_jv_str(tr_jv_get(node, "name"), app));
        snprintf(w->output, sizeof(w->output), "%s", tr_jv_str(tr_jv_get(output, "name"), ""));
        w->pid = (int)tr_jv_i64(pid, 0);
        w->focused = tr_jv_bool(tr_jv_get(node, "focused"), false);
        w->output_w = json_int(orect, "width");
        w->output_h = json_int(orect, "height");
        w->region = (tr_region_t){ json_int(rect, "x") - json_int(orect, "x"),
                                   json_int(rect, "y") - json_int(orect, "y"),
                                   json_int(rect, "width"), json_int(rect, "height") };
        if (clip_region(w)) ++n;
    }
    static const char *const lists[] = { "nodes", "floating_nodes" };
    for (size_t l = 0; l < 2; ++l) {
        const tr_jv_t *kids = tr_jv_get(node, lists[l]);
        for (size_t i = 0; i < tr_jv_len(kids); ++i)
            n = walk_sway(tr_jv_at(kids, i), output, out, n, max_out);
    }
    return n;
}

int tr_apps_parse_sway_tree(const char *json, size_t len, tr_app_window_t *out, int max_out) {
    tr_jv_t *root = tr_json_parse(json, len);
    int n = tr_jv_is_obj(root) ? walk_sway(root, NULL, out, 0, max_out) : -1;
    tr_json_free(root);
    return n;
}

int tr_apps_parse_hypr(const char *clients, size_t clients_len, const char *monitors, size_t monitors_len,
                       tr_app_window_t *out, int max_out) {
    tr_jv_t *cl = tr_json_parse(clients, clients_len);
    tr_jv_t *mo = tr_json_parse(monitors, monitors_len);
    int n = tr_jv_is_arr(cl) && tr_jv_is_arr(mo) ? 0 : -1;
    for (size_t i = 0; n >= 0 && n < max_out && i < tr_jv_len(cl); ++i) {
        const tr_jv_t *c = tr_jv_at(cl, i), *mon = NULL;
        if (!tr_jv_bool(tr_jv_get(c, "mapped"), true) || tr_jv_bool(tr_jv_get(c, "hidden"), false)) continue;
        for (size_t m = 0; m < tr_jv_len(mo); ++m)
            if (tr_jv_i64(tr_jv_get(tr_jv_at(mo, m), "id"), -2) == tr_jv_i64(tr_jv_get(c, "monitor"), -1))
                mon = tr_jv_at(mo, m);
        const char *addr = tr_jv_str(tr_jv_get(c, "address"), "");
        if (!mon || strncmp(addr, "0x", 2) != 0) continue;
        double scale = tr_jv_num(tr_jv_get(mon, "scale"), 1.0);
        if (scale <= 0) scale = 1.0;
        bool rotated = (json_int(mon, "transform") & 1) != 0;
        tr_app_window_t *w = &out[n];
        memset(w, 0, sizeof(*w));
        const tr_jv_t *at = tr_jv_get(c, "at"), *size = tr_jv_get(c, "size");
        const char *cls = tr_jv_str(tr_jv_get(c, "class"), "");
        snprintf(w->id, sizeof(w->id), "win:%s", addr + 2);
        if (!tr_apps_is_window_id(w->id)) continue;
        snprintf(w->app_id, sizeof(w->app_id), "%s", cls);
        snprintf(w->title, sizeof(w->title), "%s", tr_jv_str(tr_jv_get(c, "title"), cls));
        snprintf(w->output, sizeof(w->output), "%s", tr_jv_str(tr_jv_get(mon, "name"), ""));
        w->pid = json_int(c, "pid");
        w->focused = tr_jv_i64(tr_jv_get(c, "focusHistoryID"), -1) == 0;
        w->output_w = (int)(json_int(mon, rotated ? "height" : "width") / scale + 0.5);
        w->output_h = (int)(json_int(mon, rotated ? "width" : "height") / scale + 0.5);
        w->region = (tr_region_t){ (int)tr_jv_i64(tr_jv_at(at, 0), 0) - json_int(mon, "x"),
                                   (int)tr_jv_i64(tr_jv_at(at, 1), 0) - json_int(mon, "y"),
                                   (int)tr_jv_i64(tr_jv_at(size, 0), 0), (int)tr_jv_i64(tr_jv_at(size, 1), 0) };
        if (clip_region(w)) ++n;
    }
    tr_json_free(cl);
    tr_json_free(mo);
    return n;
}

static char *ipc(const char *const argv[], size_t *len) {
    char *out = NULL;
    *len = 0;
    if (tr_hypr_ctl_run(argv, IPC_TIMEOUT_MS, IPC_MAX_BYTES, &out, len) == 0) return out;
    free(out);
    return NULL;
}

int tr_apps_list_windows(tr_app_window_t *out, int max_out) {
    int n = -1;
    if (on_sway()) {
        size_t len;
        char *tree = ipc((const char *const[]){ "swaymsg", "-r", "-t", "get_tree", NULL }, &len);
        if (tree) n = tr_apps_parse_sway_tree(tree, len, out, max_out);
        free(tree);
    } else if (on_hypr()) {
        size_t cl_len, mo_len;
        char *cl = ipc((const char *const[]){ "hyprctl", "-j", "clients", NULL }, &cl_len);
        char *mo = ipc((const char *const[]){ "hyprctl", "-j", "monitors", NULL }, &mo_len);
        if (cl && mo) n = tr_apps_parse_hypr(cl, cl_len, mo, mo_len, out, max_out);
        free(cl);
        free(mo);
    } else if (on_x11()) {
        n = tr_apps_x11_list_windows(out, max_out);
    }
    return n;
}

bool tr_apps_find_window(const char *id, tr_app_window_t *out) {
    if (!tr_apps_is_window_id(id)) return false;
    tr_app_window_t *all = calloc(TR_APPS_MAX_WINDOWS, sizeof(*all));
    if (!all) return false;
    int n = tr_apps_list_windows(all, TR_APPS_MAX_WINDOWS);
    bool found = false;
    for (int i = 0; i < n && !found; ++i) {
        if (strcmp(all[i].id, id) != 0) continue;
        *out = all[i];
        found = true;
    }
    free(all);
    return found;
}

static int window_command(const char *id, const char *sway, const char *hypr) {
    if (!tr_apps_is_window_id(id)) return -1;
    char target[96];
    size_t len;
    char *out;
    if (on_sway()) {
        snprintf(target, sizeof(target), "[con_id=%llu] %s", strtoull(id + 4, NULL, 16), sway);
        out = ipc((const char *const[]){ "swaymsg", target, NULL }, &len);
    } else {
        snprintf(target, sizeof(target), "address:0x%s", id + 4);
        out = ipc((const char *const[]){ "hyprctl", "dispatch", hypr, target, NULL }, &len);
    }
    int rc = out ? 0 : -1;
    free(out);
    return rc;
}

int tr_apps_focus_window(const char *id) {
    if (on_x11()) return tr_apps_x11_focus_window(id);
    return window_command(id, "focus", "focuswindow");
}

int tr_apps_close_window(const char *id) {
    if (on_x11()) return tr_apps_x11_close_window(id);
    return window_command(id, "kill", "closewindow");
}
