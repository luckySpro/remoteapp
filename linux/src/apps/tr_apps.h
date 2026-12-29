#pragma once

#include "tr_capture.h"
#include "tr_json.h"

#include <stdbool.h>
#include <stddef.h>

/* Single-application remoting: window enumeration, focus and launching on
 * compositors that expose an IPC (Hyprland, Sway). Window ids are "win:<n>". */

#define TR_APPS_MAX_WINDOWS 128

typedef struct {
    int x, y, w, h; /* logical pixels, relative to the output origin */
} tr_region_t;

typedef struct {
    char id[64];
    char app_id[128];
    char title[256];
    char output[64];
    int pid;
    bool focused;
    tr_region_t region;     /* clipped to the output */
    int output_w, output_h; /* logical output size */
} tr_app_window_t;

bool tr_apps_supported(void);
bool tr_apps_is_window_id(const char *id);
/* Returns the number of windows written, or -1 when the compositor IPC is unavailable. */
int tr_apps_list_windows(tr_app_window_t *out, int max_out);
bool tr_apps_find_window(const char *id, tr_app_window_t *out);
int tr_apps_focus_window(const char *id);
/* Ask a window to close, as its own close button would. */
int tr_apps_close_window(const char *id);
/* Launch an installed desktop entry ("app:<file>.desktop") and wait for its window. */
int tr_apps_launch(const char *id, char *window_id, size_t cap);
/* {"supported":..,"windows":[..],"apps":[..]} — caller frees. */
char *tr_apps_json(size_t *out_len);
/* Resolve an icon file (PNG or SVG) for a desktop entry id or a window app id. */
bool tr_apps_icon_path(const char *id, char *out, size_t cap);

/* Parsers, separated for tests. */
int tr_apps_parse_sway_tree(const char *json, size_t len, tr_app_window_t *out, int max_out);
int tr_apps_parse_hypr(const char *clients, size_t clients_len, const char *monitors, size_t monitors_len,
                       tr_app_window_t *out, int max_out);
/* Split a desktop-entry Exec line into argv, dropping field codes. Returns argc, or -1. */
int tr_apps_split_exec(const char *exec, char *buf, size_t cap, const char **argv, int max_args);
