#ifndef _GNU_SOURCE
#define _GNU_SOURCE
#endif

#include "tr_apps_x11.h"
#include "capture/tr_capture_x11.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#ifdef REMOTEAPP_HAS_X11

#include <X11/Xatom.h>
#include <X11/Xlib.h>
#include <X11/Xutil.h>

static int x11_apps_error_handler(Display *dpy, XErrorEvent *ev) {
    (void)dpy;
    (void)ev;
    return 0;
}

bool tr_apps_x11_available(void) {
    const char *wl = getenv("WAYLAND_DISPLAY");
    if (wl && wl[0]) return false;
    return tr_capture_x11_is_available();
}

static bool get_window_prop(Display *dpy, Window win, Atom prop, Atom req_type,
                            unsigned char **out_data, unsigned long *out_items,
                            int *out_format) {
    Atom actual_type = None;
    int actual_fmt = 0;
    unsigned long nitems = 0, bytes_after = 0;
    unsigned char *data = NULL;
    if (XGetWindowProperty(dpy, win, prop, 0, 4096, False, req_type,
                           &actual_type, &actual_fmt, &nitems, &bytes_after, &data) != Success) {
        return false;
    }
    if (!data || nitems == 0) {
        if (data) XFree(data);
        return false;
    }
    *out_data = data;
    if (out_items) *out_items = nitems;
    if (out_format) *out_format = actual_fmt;
    return true;
}

static bool atom_list_has(Display *dpy, Window win, Atom prop, Atom target) {
    if (target == None) return false;
    unsigned char *data = NULL;
    unsigned long nitems = 0;
    int fmt = 0;
    if (!get_window_prop(dpy, win, prop, XA_ATOM, &data, &nitems, &fmt)) return false;
    bool hit = false;
    if (fmt == 32) {
        Atom *atoms = (Atom *)data;
        for (unsigned long i = 0; i < nitems; ++i) {
            if (atoms[i] == target) {
                hit = true;
                break;
            }
        }
    }
    XFree(data);
    return hit;
}

static bool read_window_title(Display *dpy, Window win, Atom net_wm_name, Atom utf8_str,
                              char *out, size_t cap) {
    out[0] = '\0';
    unsigned char *data = NULL;
    unsigned long nitems = 0;
    int fmt = 0;
    if (net_wm_name != None && utf8_str != None &&
        get_window_prop(dpy, win, net_wm_name, utf8_str, &data, &nitems, &fmt) && fmt == 8) {
        size_t len = nitems < cap - 1 ? nitems : cap - 1;
        memcpy(out, data, len);
        out[len] = '\0';
        XFree(data);
        if (out[0]) return true;
    }
    if (get_window_prop(dpy, win, XA_WM_NAME, AnyPropertyType, &data, &nitems, &fmt) && fmt == 8) {
        size_t len = nitems < cap - 1 ? nitems : cap - 1;
        memcpy(out, data, len);
        out[len] = '\0';
        XFree(data);
        return out[0] != '\0';
    }
    return false;
}

static void read_window_class(Display *dpy, Window win, char *out, size_t cap) {
    out[0] = '\0';
    XClassHint hint;
    memset(&hint, 0, sizeof(hint));
    if (XGetClassHint(dpy, win, &hint)) {
        const char *cls = (hint.res_class && hint.res_class[0]) ? hint.res_class :
                          (hint.res_name && hint.res_name[0]) ? hint.res_name : "";
        snprintf(out, cap, "%s", cls);
        if (hint.res_name) XFree(hint.res_name);
        if (hint.res_class) XFree(hint.res_class);
    }
}

static int read_window_pid(Display *dpy, Window win, Atom net_wm_pid) {
    if (net_wm_pid == None) return 0;
    unsigned char *data = NULL;
    unsigned long nitems = 0;
    int fmt = 0;
    if (!get_window_prop(dpy, win, net_wm_pid, XA_CARDINAL, &data, &nitems, &fmt)) return 0;
    int pid = 0;
    if (fmt == 32 && nitems >= 1) {
        pid = (int)(*(unsigned long *)data);
    }
    XFree(data);
    return pid;
}

static void read_gtk_frame_extents(Display *dpy, Window win, Atom gtk_extents,
                                   int *left, int *right, int *top, int *bottom) {
    *left = *right = *top = *bottom = 0;
    if (gtk_extents == None) return;
    unsigned char *data = NULL;
    unsigned long nitems = 0;
    int fmt = 0;
    if (!get_window_prop(dpy, win, gtk_extents, XA_CARDINAL, &data, &nitems, &fmt)) return;
    if (fmt == 32 && nitems >= 4) {
        unsigned long *v = (unsigned long *)data;
        *left = (int)v[0];
        *right = (int)v[1];
        *top = (int)v[2];
        *bottom = (int)v[3];
    }
    XFree(data);
}

static const tr_display_t *match_display_for_rect(const tr_display_t *displays, int disp_count,
                                                  int wx, int wy, int ww, int wh) {
    if (!displays || disp_count <= 0) return NULL;
    const tr_display_t *best = &displays[0];
    int64_t best_area = -1;
    for (int i = 0; i < disp_count; ++i) {
        int x0 = wx > displays[i].x ? wx : displays[i].x;
        int y0 = wy > displays[i].y ? wy : displays[i].y;
        int x1 = (wx + ww) < (displays[i].x + displays[i].width)
                     ? (wx + ww)
                     : (displays[i].x + displays[i].width);
        int y1 = (wy + wh) < (displays[i].y + displays[i].height)
                     ? (wy + wh)
                     : (displays[i].y + displays[i].height);
        int64_t area = (x1 > x0 && y1 > y0) ? (int64_t)(x1 - x0) * (int64_t)(y1 - y0) : 0;
        if (area > best_area) {
            best_area = area;
            best = &displays[i];
        }
    }
    return best;
}

int tr_apps_x11_list_windows(tr_app_window_t *out, int max_out) {
    if (!out || max_out <= 0 || !tr_apps_x11_available()) return -1;

    XInitThreads();
    Display *dpy = XOpenDisplay(NULL);
    if (!dpy) return -1;
    XErrorHandler prev_handler = XSetErrorHandler(x11_apps_error_handler);

    int scr = DefaultScreen(dpy);
    Window root = RootWindow(dpy, scr);

    tr_display_t displays[16];
    int disp_count = tr_capture_x11_list_displays(displays, 16);
    if (disp_count <= 0) {
        XSetErrorHandler(prev_handler);
        XCloseDisplay(dpy);
        return -1;
    }

    Atom net_client_list_stacking = XInternAtom(dpy, "_NET_CLIENT_LIST_STACKING", False);
    Atom net_client_list = XInternAtom(dpy, "_NET_CLIENT_LIST", False);
    Atom net_active_win = XInternAtom(dpy, "_NET_ACTIVE_WINDOW", False);
    Atom net_wm_name = XInternAtom(dpy, "_NET_WM_NAME", False);
    Atom utf8_str = XInternAtom(dpy, "UTF8_STRING", False);
    Atom net_wm_pid = XInternAtom(dpy, "_NET_WM_PID", False);
    Atom net_wm_state = XInternAtom(dpy, "_NET_WM_STATE", False);
    Atom net_state_hidden = XInternAtom(dpy, "_NET_WM_STATE_HIDDEN", False);
    Atom net_state_skip_tb = XInternAtom(dpy, "_NET_WM_STATE_SKIP_TASKBAR", False);
    Atom net_wm_type = XInternAtom(dpy, "_NET_WM_WINDOW_TYPE", False);
    Atom net_type_desktop = XInternAtom(dpy, "_NET_WM_WINDOW_TYPE_DESKTOP", False);
    Atom net_type_dock = XInternAtom(dpy, "_NET_WM_WINDOW_TYPE_DOCK", False);
    Atom net_type_splash = XInternAtom(dpy, "_NET_WM_WINDOW_TYPE_SPLASH", False);
    Atom net_type_notif = XInternAtom(dpy, "_NET_WM_WINDOW_TYPE_NOTIFICATION", False);
    Atom gtk_extents = XInternAtom(dpy, "_GTK_FRAME_EXTENTS", False);

    Window active_win = None;
    {
        unsigned char *data = NULL;
        unsigned long nitems = 0;
        int fmt = 0;
        if (get_window_prop(dpy, root, net_active_win, XA_WINDOW, &data, &nitems, &fmt)) {
            if (fmt == 32 && nitems >= 1) active_win = *(Window *)data;
            XFree(data);
        }
    }

    unsigned char *list_data = NULL;
    unsigned long list_n = 0;
    int list_fmt = 0;
    bool got_list = get_window_prop(dpy, root, net_client_list_stacking, XA_WINDOW,
                                    &list_data, &list_n, &list_fmt);
    if (!got_list) {
        got_list = get_window_prop(dpy, root, net_client_list, XA_WINDOW,
                                   &list_data, &list_n, &list_fmt);
    }

    int count = 0;
    if (got_list && list_fmt == 32) {
        Window *wins = (Window *)list_data;
        /* Walk top-to-bottom in stacking order so focused/recent windows come first. */
        for (long idx = (long)list_n - 1; idx >= 0 && count < max_out; --idx) {
            Window win = wins[idx];
            if (win == None || win == root) continue;

            if (atom_list_has(dpy, win, net_wm_type, net_type_desktop) ||
                atom_list_has(dpy, win, net_wm_type, net_type_dock) ||
                atom_list_has(dpy, win, net_wm_type, net_type_splash) ||
                atom_list_has(dpy, win, net_wm_type, net_type_notif)) {
                continue;
            }
            if (atom_list_has(dpy, win, net_wm_state, net_state_skip_tb) ||
                atom_list_has(dpy, win, net_wm_state, net_state_hidden)) {
                continue;
            }

            XWindowAttributes attr;
            if (!XGetWindowAttributes(dpy, win, &attr)) continue;
            if (attr.map_state != IsViewable || attr.width < 16 || attr.height < 16) continue;

            int abs_x = 0, abs_y = 0;
            Window child = None;
            if (!XTranslateCoordinates(dpy, win, root, 0, 0, &abs_x, &abs_y, &child)) continue;

            int ext_l = 0, ext_r = 0, ext_t = 0, ext_b = 0;
            read_gtk_frame_extents(dpy, win, gtk_extents, &ext_l, &ext_r, &ext_t, &ext_b);
            int wx = abs_x + ext_l;
            int wy = abs_y + ext_t;
            int ww = attr.width - ext_l - ext_r;
            int wh = attr.height - ext_t - ext_b;
            if (ww < 16 || wh < 16) {
                wx = abs_x;
                wy = abs_y;
                ww = attr.width;
                wh = attr.height;
            }

            const tr_display_t *disp = match_display_for_rect(displays, disp_count, wx, wy, ww, wh);
            if (!disp || disp->width <= 0 || disp->height <= 0) continue;

            int rx = wx - disp->x;
            int ry = wy - disp->y;
            int right = rx + ww;
            int bottom = ry + wh;
            if (rx < 0) rx = 0;
            if (ry < 0) ry = 0;
            if (right > disp->width) right = disp->width;
            if (bottom > disp->height) bottom = disp->height;
            int rw = right - rx;
            int rh = bottom - ry;
            if (rw < 16 || rh < 16) continue;

            tr_app_window_t *w = &out[count];
            memset(w, 0, sizeof(*w));
            snprintf(w->id, sizeof(w->id), "win:%llx", (unsigned long long)win);
            read_window_class(dpy, win, w->app_id, sizeof(w->app_id));
            if (!read_window_title(dpy, win, net_wm_name, utf8_str, w->title, sizeof(w->title))) {
                snprintf(w->title, sizeof(w->title), "%s", w->app_id[0] ? w->app_id : w->id);
            }
            if (!w->app_id[0] && !w->title[0]) continue;
            snprintf(w->output, sizeof(w->output), "%s", disp->id);
            w->pid = read_window_pid(dpy, win, net_wm_pid);
            w->focused = (win == active_win);
            w->output_w = disp->width;
            w->output_h = disp->height;
            w->region = (tr_region_t){ rx, ry, rw, rh };
            count++;
        }
    }

    if (list_data) XFree(list_data);
    XSetErrorHandler(prev_handler);
    XCloseDisplay(dpy);
    return count;
}

static bool parse_x11_window_id(const char *id, Window *out_win) {
    if (!tr_apps_is_window_id(id) || !out_win) return false;
    unsigned long long val = strtoull(id + 4, NULL, 16);
    if (val == 0) return false;
    *out_win = (Window)val;
    return true;
}

static void send_ewmh_client_message(Display *dpy, Window root, Window win,
                                     Atom msg_type, long d0, long d1, long d2) {
    XEvent ev;
    memset(&ev, 0, sizeof(ev));
    ev.xclient.type = ClientMessage;
    ev.xclient.window = win;
    ev.xclient.message_type = msg_type;
    ev.xclient.format = 32;
    ev.xclient.data.l[0] = d0;
    ev.xclient.data.l[1] = d1;
    ev.xclient.data.l[2] = d2;
    XSendEvent(dpy, root, False,
               SubstructureRedirectMask | SubstructureNotifyMask, &ev);
}

int tr_apps_x11_focus_window(const char *id) {
    Window win = None;
    if (!parse_x11_window_id(id, &win) || !tr_apps_x11_available()) return -1;

    XInitThreads();
    Display *dpy = XOpenDisplay(NULL);
    if (!dpy) return -1;
    XErrorHandler prev_handler = XSetErrorHandler(x11_apps_error_handler);

    Window root = DefaultRootWindow(dpy);
    Atom net_wm_desktop = XInternAtom(dpy, "_NET_WM_DESKTOP", False);
    Atom net_cur_desktop = XInternAtom(dpy, "_NET_CURRENT_DESKTOP", False);
    Atom net_active_win = XInternAtom(dpy, "_NET_ACTIVE_WINDOW", False);

    unsigned char *desk_data = NULL;
    unsigned long nitems = 0;
    int fmt = 0;
    if (get_window_prop(dpy, win, net_wm_desktop, XA_CARDINAL, &desk_data, &nitems, &fmt)) {
        if (fmt == 32 && nitems >= 1) {
            unsigned long desk = *(unsigned long *)desk_data;
            if (desk != 0xFFFFFFFFUL) {
                send_ewmh_client_message(dpy, root, root, net_cur_desktop, (long)desk, CurrentTime, 0);
            }
        }
        XFree(desk_data);
    }

    XMapRaised(dpy, win);
    send_ewmh_client_message(dpy, root, win, net_active_win, 2, CurrentTime, 0);
    XSync(dpy, False);

    XSetErrorHandler(prev_handler);
    XCloseDisplay(dpy);
    return 0;
}

int tr_apps_x11_close_window(const char *id) {
    Window win = None;
    if (!parse_x11_window_id(id, &win) || !tr_apps_x11_available()) return -1;

    XInitThreads();
    Display *dpy = XOpenDisplay(NULL);
    if (!dpy) return -1;
    XErrorHandler prev_handler = XSetErrorHandler(x11_apps_error_handler);

    Window root = DefaultRootWindow(dpy);
    Atom net_close_win = XInternAtom(dpy, "_NET_CLOSE_WINDOW", False);
    send_ewmh_client_message(dpy, root, win, net_close_win, CurrentTime, 2, 0);
    XSync(dpy, False);

    XSetErrorHandler(prev_handler);
    XCloseDisplay(dpy);
    return 0;
}

#else /* !REMOTEAPP_HAS_X11 */

bool tr_apps_x11_available(void) { return false; }
int tr_apps_x11_list_windows(tr_app_window_t *out, int max_out) { (void)out; (void)max_out; return -1; }
int tr_apps_x11_focus_window(const char *id) { (void)id; return -1; }
int tr_apps_x11_close_window(const char *id) { (void)id; return -1; }

#endif /* REMOTEAPP_HAS_X11 */
