#ifndef _GNU_SOURCE
#define _GNU_SOURCE
#endif

#include "tr_capture_x11.h"
#include "tr_capture_internal.h"
#include "tr_capture_refresh.h"

#include <math.h>
#include <poll.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

bool tr_x11_compute_capture_rect(int disp_x, int disp_y, int disp_w, int disp_h,
                                 int region_x, int region_y, int region_w, int region_h,
                                 int screen_w, int screen_h,
                                 tr_x11_rect_t *out) {
    if (!out || disp_w <= 0 || disp_h <= 0 || screen_w <= 0 || screen_h <= 0) {
        return false;
    }

    int rx = disp_x;
    int ry = disp_y;
    int rw = disp_w;
    int rh = disp_h;

    if (region_w > 0 && region_h > 0) {
        int x0 = region_x < 0 ? 0 : region_x;
        int y0 = region_y < 0 ? 0 : region_y;
        int x1 = region_x + region_w;
        int y1 = region_y + region_h;
        if (x1 > disp_w) x1 = disp_w;
        if (y1 > disp_h) y1 = disp_h;
        if (x1 - x0 >= 16 && y1 - y0 >= 16) {
            rx = disp_x + x0;
            ry = disp_y + y0;
            rw = x1 - x0;
            rh = y1 - y0;
        }
    }

    if (rx < 0) { rw += rx; rx = 0; }
    if (ry < 0) { rh += ry; ry = 0; }
    if (rx + rw > screen_w) rw = screen_w - rx;
    if (ry + rh > screen_h) rh = screen_h - ry;

    /* Align width and height down to even dimensions for YUV420 encoders (NVENC/x264). */
    rw &= ~1;
    rh &= ~1;
    if (rw < 16 || rh < 16) {
        return false;
    }

    out->x = rx;
    out->y = ry;
    out->w = rw;
    out->h = rh;
    return true;
}

bool tr_x11_frame_changed(const uint8_t *prev, int prev_w, int prev_h, uint32_t prev_stride,
                          const uint8_t *cur, int cur_w, int cur_h, uint32_t cur_stride) {
    if (!cur || cur_w <= 0 || cur_h <= 0) return false;
    if (!prev || prev_w != cur_w || prev_h != cur_h) return true;
    size_t row_bytes = (size_t)cur_w * 4u;
    if (prev_stride < row_bytes || cur_stride < row_bytes) return true;
    if (prev_stride == row_bytes && cur_stride == row_bytes) {
        return memcmp(prev, cur, row_bytes * (size_t)cur_h) != 0;
    }
    for (int y = 0; y < cur_h; ++y) {
        if (memcmp(prev + (size_t)y * prev_stride,
                   cur + (size_t)y * cur_stride,
                   row_bytes) != 0) {
            return true;
        }
    }
    return false;
}

#ifdef REMOTEAPP_HAS_X11

#include <X11/Xlib.h>
#include <X11/Xutil.h>
#include <X11/extensions/XShm.h>
#include <X11/extensions/Xfixes.h>
#include <X11/extensions/Xrandr.h>
#include <sys/ipc.h>
#include <sys/shm.h>

static pthread_once_t g_x11_init_once = PTHREAD_ONCE_INIT;
static _Atomic bool g_x11_error_seen = false;

static int x11_nonfatal_error_handler(Display *dpy, XErrorEvent *ev) {
    (void)dpy;
    (void)ev;
    atomic_store(&g_x11_error_seen, true);
    return 0;
}

static void init_x11_threading(void) {
    XInitThreads();
    XSetErrorHandler(x11_nonfatal_error_handler);
}

static void ensure_x11_init(void) {
    pthread_once(&g_x11_init_once, init_x11_threading);
}

static int64_t x11_mono_us(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (int64_t)ts.tv_sec * 1000000LL + (int64_t)ts.tv_nsec / 1000LL;
}

static bool has_display_env(void) {
    const char *d = getenv("DISPLAY");
    return d != NULL && d[0] != '\0';
}

bool tr_capture_x11_is_available(void) {
    if (!has_display_env()) return false;
    ensure_x11_init();
    Display *dpy = XOpenDisplay(NULL);
    if (!dpy) return false;
    XCloseDisplay(dpy);
    return true;
}

static int mode_refresh_hz(const XRRScreenResources *res, RRMode mode_id) {
    if (!res || mode_id == None) return 60;
    for (int i = 0; i < res->nmode; ++i) {
        const XRRModeInfo *m = &res->modes[i];
        if (m->id != mode_id) continue;
        if (m->hTotal > 0 && m->vTotal > 0 && m->dotClock > 0) {
            double denom = (double)m->hTotal * (double)m->vTotal;
            if (m->modeFlags & RR_DoubleScan) denom *= 2.0;
            if (m->modeFlags & RR_Interlace) denom /= 2.0;
            if (denom > 0.0) {
                int hz = (int)lround((double)m->dotClock / denom);
                if (hz >= 15 && hz <= 480) return hz;
            }
        }
        break;
    }
    return 60;
}

int tr_capture_x11_list_displays(tr_display_t *out, int max_out) {
    if (!out || max_out <= 0 || !has_display_env()) return -1;
    ensure_x11_init();

    Display *dpy = XOpenDisplay(NULL);
    if (!dpy) return -1;

    int scr = DefaultScreen(dpy);
    Window root = RootWindow(dpy, scr);
    int count = 0;

    int rr_ev = 0, rr_err = 0;
    if (XRRQueryExtension(dpy, &rr_ev, &rr_err)) {
        XRRScreenResources *res = XRRGetScreenResourcesCurrent(dpy, root);
        if (res) {
            RROutput primary_out = XRRGetOutputPrimary(dpy, root);
            bool any_primary = false;
            for (int i = 0; i < res->noutput && count < max_out; ++i) {
                XRROutputInfo *oi = XRRGetOutputInfo(dpy, res, res->outputs[i]);
                if (!oi) continue;
                if (oi->connection == RR_Connected && oi->crtc != None) {
                    XRRCrtcInfo *ci = XRRGetCrtcInfo(dpy, res, oi->crtc);
                    if (ci && ci->width > 0 && ci->height > 0) {
                        tr_display_t disp;
                        memset(&disp, 0, sizeof(disp));
                        snprintf(disp.id, sizeof(disp.id), "%s",
                                 (oi->name && oi->name[0]) ? oi->name : "X11-0");
                        snprintf(disp.name, sizeof(disp.name), "%s", disp.id);
                        disp.x = ci->x;
                        disp.y = ci->y;
                        disp.width = (int32_t)ci->width;
                        disp.height = (int32_t)ci->height;
                        disp.refresh_hz = mode_refresh_hz(res, ci->mode);
                        disp.scale = 1.0f;
                        disp.primary = (res->outputs[i] == primary_out);
                        if (disp.primary) any_primary = true;
                        out[count++] = disp;
                    }
                    if (ci) XRRFreeCrtcInfo(ci);
                }
                XRRFreeOutputInfo(oi);
            }
            if (count > 0 && !any_primary) {
                out[0].primary = true;
            }
            XRRFreeScreenResources(res);
        }
    }

    if (count == 0) {
        int sw = DisplayWidth(dpy, scr);
        int sh = DisplayHeight(dpy, scr);
        if (sw > 0 && sh > 0) {
            tr_display_t disp;
            memset(&disp, 0, sizeof(disp));
            snprintf(disp.id, sizeof(disp.id), "X11-0");
            snprintf(disp.name, sizeof(disp.name), "X11 Display");
            disp.width = sw;
            disp.height = sh;
            disp.refresh_hz = 60;
            disp.scale = 1.0f;
            disp.primary = true;
            out[count++] = disp;
        }
    }

    XCloseDisplay(dpy);
    return count;
}

typedef struct {
    bool            use_shm;
    XImage         *img;
    XShmSegmentInfo shminfo;
    bool            shm_attached;
    int             width;
    int             height;
    uint8_t        *fallback_buf;
    size_t          fallback_cap;
} x11_grab_buf_t;

static void x11_grab_buf_destroy(Display *dpy, x11_grab_buf_t *gb) {
    if (!gb) return;
    if (gb->shm_attached && dpy) {
        XShmDetach(dpy, &gb->shminfo);
        XSync(dpy, False);
        gb->shm_attached = false;
    }
    if (gb->img) {
        XDestroyImage(gb->img);
        gb->img = NULL;
    }
    if (gb->shminfo.shmaddr && gb->shminfo.shmaddr != (char *)-1) {
        shmdt(gb->shminfo.shmaddr);
        gb->shminfo.shmaddr = NULL;
    }
    if (gb->shminfo.shmid >= 0) {
        shmctl(gb->shminfo.shmid, IPC_RMID, NULL);
        gb->shminfo.shmid = -1;
    }
    free(gb->fallback_buf);
    gb->fallback_buf = NULL;
    gb->fallback_cap = 0;
    gb->width = 0;
    gb->height = 0;
    gb->use_shm = false;
}

static bool x11_grab_buf_ensure(Display *dpy, int scr, bool shm_ext,
                                x11_grab_buf_t *gb, int w, int h) {
    if (gb->width == w && gb->height == h && (gb->use_shm || gb->fallback_buf)) {
        return true;
    }
    x11_grab_buf_destroy(dpy, gb);
    gb->shminfo.shmid = -1;

    if (shm_ext) {
        Visual *vis = DefaultVisual(dpy, scr);
        int depth = DefaultDepth(dpy, scr);
        XImage *img = XShmCreateImage(dpy, vis, (unsigned)depth, ZPixmap, NULL,
                                      &gb->shminfo, (unsigned)w, (unsigned)h);
        if (img && img->bits_per_pixel == 32) {
            size_t sz = (size_t)img->bytes_per_line * (size_t)img->height;
            int shmid = shmget(IPC_PRIVATE, sz, IPC_CREAT | 0600);
            if (shmid >= 0) {
                char *addr = (char *)shmat(shmid, NULL, 0);
                if (addr != (char *)-1) {
                    gb->shminfo.shmid = shmid; /* The server attaches by this id. */
                    gb->shminfo.shmaddr = addr;
                    gb->shminfo.readOnly = False;
                    img->data = addr;
                    atomic_store(&g_x11_error_seen, false);
                    bool attached = XShmAttach(dpy, &gb->shminfo) != 0;
                    XSync(dpy, False);
                    /* Both sides are attached now. Mark for removal, so that nothing leaks on exit. */
                    shmctl(shmid, IPC_RMID, NULL);
                    gb->shminfo.shmid = -1;
                    if (attached) {
                        if (!atomic_load(&g_x11_error_seen)) {
                            gb->img = img;
                            gb->shm_attached = true;
                            gb->use_shm = true;
                            gb->width = w;
                            gb->height = h;
                            return true;
                        }
                    }
                    shmdt(addr);
                    gb->shminfo.shmaddr = NULL;
                } else {
                    shmctl(shmid, IPC_RMID, NULL);
                }
            }
            img->data = NULL;
            XDestroyImage(img);
        } else if (img) {
            XDestroyImage(img);
        }
    }

    size_t sz = (size_t)w * (size_t)h * 4u;
    gb->fallback_buf = (uint8_t *)malloc(sz);
    if (!gb->fallback_buf) return false;
    gb->fallback_cap = sz;
    gb->use_shm = false;
    gb->width = w;
    gb->height = h;
    return true;
}

static void composite_xfixes_cursor(Display *dpy, uint8_t *pixels, int stride,
                                    int cap_x, int cap_y, int cap_w, int cap_h) {
    XFixesCursorImage *cur = XFixesGetCursorImage(dpy);
    if (!cur || !cur->pixels || cur->width == 0 || cur->height == 0) {
        if (cur) XFree(cur);
        return;
    }

    int cx = (int)cur->x - (int)cur->xhot - cap_x;
    int cy = (int)cur->y - (int)cur->yhot - cap_y;
    int cw = (int)cur->width;
    int ch = (int)cur->height;

    int x0 = cx < 0 ? 0 : cx;
    int y0 = cy < 0 ? 0 : cy;
    int x1 = cx + cw > cap_w ? cap_w : cx + cw;
    int y1 = cy + ch > cap_h ? cap_h : cy + ch;

    for (int y = y0; y < y1; ++y) {
        int sy = y - cy;
        uint8_t *dst_row = pixels + (size_t)y * (size_t)stride;
        for (int x = x0; x < x1; ++x) {
            int sx = x - cx;
            /* XFixesCursorImage.pixels stores premultiplied ARGB in the low 32 bits of each unsigned long. */
            uint32_t argb = (uint32_t)(cur->pixels[sy * cw + sx] & 0xFFFFFFFFUL);
            uint32_t a = (argb >> 24) & 0xFFu;
            if (a == 0) continue;
            uint32_t sr = (argb >> 16) & 0xFFu;
            uint32_t sg = (argb >> 8) & 0xFFu;
            uint32_t sb = argb & 0xFFu;
            uint8_t *d = dst_row + (size_t)x * 4u;
            if (a == 255u) {
                d[0] = (uint8_t)sb;
                d[1] = (uint8_t)sg;
                d[2] = (uint8_t)sr;
                d[3] = 0xFFu;
            } else {
                uint32_t inv = 255u - a;
                uint32_t db = sb + ((uint32_t)d[0] * inv + 127u) / 255u;
                uint32_t dg = sg + ((uint32_t)d[1] * inv + 127u) / 255u;
                uint32_t dr = sr + ((uint32_t)d[2] * inv + 127u) / 255u;
                d[0] = (uint8_t)(db > 255u ? 255u : db);
                d[1] = (uint8_t)(dg > 255u ? 255u : dg);
                d[2] = (uint8_t)(dr > 255u ? 255u : dr);
                d[3] = 0xFFu;
            }
        }
    }

    XFree(cur);
}

static bool resolve_target_display(const char *display_id, tr_display_t *out) {
    tr_display_t list[TR_MAX_OUTPUTS];
    int n = tr_capture_x11_list_displays(list, TR_MAX_OUTPUTS);
    if (n <= 0) return false;

    const tr_display_t *chosen = NULL;
    const tr_display_t *primary = NULL;
    for (int i = 0; i < n; ++i) {
        if (list[i].primary && !primary) primary = &list[i];
        if (display_id && display_id[0] && strcmp(list[i].id, display_id) == 0) {
            chosen = &list[i];
            break;
        }
    }
    if (!chosen) chosen = primary ? primary : &list[0];
    *out = *chosen;
    return true;
}

static void emit_x11_frame(tr_capture_t *cap, const uint8_t *pixels,
                           int w, int h, uint32_t stride,
                           uint8_t settle_step, int64_t *last_pts_us) {
    if (!cap || !cap->on_frame || !pixels || w <= 0 || h <= 0) return;
    int64_t pts = x11_mono_us();
    if (*last_pts_us > 0 && pts <= *last_pts_us) {
        pts = *last_pts_us + 1;
    }
    *last_pts_us = pts;

    tr_frame_t frame;
    memset(&frame, 0, sizeof(frame));
    frame.source_cap = cap;
    frame.width = (uint32_t)w;
    frame.height = (uint32_t)h;
    frame.stride = stride;
    frame.drm_format = TR_DRM_FORMAT_XRGB8888;
    frame.dmabuf_fd = -1;
    frame.shm_data = pixels;
    frame.shm_size = (size_t)stride * (size_t)h;
    frame.pts_us = pts;
    frame.is_dmabuf = false;
    frame.settle_step = settle_step;
    cap->on_frame(&frame, cap->userdata);
}

static bool save_prev_frame(uint8_t **prev_buf, size_t *prev_cap,
                            int *prev_w, int *prev_h, uint32_t *prev_stride,
                            const uint8_t *pixels, int w, int h, uint32_t stride) {
    size_t row_bytes = (size_t)w * 4u;
    size_t need = row_bytes * (size_t)h;
    if (*prev_cap < need) {
        uint8_t *nb = (uint8_t *)realloc(*prev_buf, need);
        if (!nb) return false;
        *prev_buf = nb;
        *prev_cap = need;
    }
    if (stride == row_bytes) {
        memcpy(*prev_buf, pixels, need);
    } else {
        for (int y = 0; y < h; ++y) {
            memcpy(*prev_buf + (size_t)y * row_bytes,
                   pixels + (size_t)y * stride,
                   row_bytes);
        }
    }
    *prev_w = w;
    *prev_h = h;
    *prev_stride = (uint32_t)row_bytes;
    return true;
}

static void *x11_capture_thread_main(void *arg) {
    tr_capture_t *cap = (tr_capture_t *)arg;
    ensure_x11_init();

    Display *dpy = XOpenDisplay(NULL);
    if (!dpy) {
        snprintf(cap->startup_error, sizeof(cap->startup_error), "Cannot open X11 display");
        atomic_store(&cap->active, false);
        return NULL;
    }

    /* Subscribe before reading the geometry, so that no change is missed in between. */
    int rr_ev = 0, rr_err = 0;
    bool has_rr = XRRQueryExtension(dpy, &rr_ev, &rr_err) != 0;
    if (has_rr) {
        XRRSelectInput(dpy, DefaultRootWindow(dpy),
                       RRScreenChangeNotifyMask | RRCrtcChangeNotifyMask);
        XSync(dpy, False);
    }

    tr_display_t disp;
    if (!resolve_target_display(cap->display_id, &disp)) {
        snprintf(cap->startup_error, sizeof(cap->startup_error), "No active X11 displays found");
        XCloseDisplay(dpy);
        atomic_store(&cap->active, false);
        return NULL;
    }
    if (!cap->display_id[0]) {
        snprintf(cap->display_id, sizeof(cap->display_id), "%s", disp.id);
    }
    snprintf(cap->target_output_name, sizeof(cap->target_output_name), "%s", disp.id);
    cap->monitor_hz = disp.refresh_hz > 0 ? disp.refresh_hz : 60;

    int scr = DefaultScreen(dpy);
    Window root = RootWindow(dpy, scr);
    int screen_w = DisplayWidth(dpy, scr);
    int screen_h = DisplayHeight(dpy, scr);

    bool shm_ext = XShmQueryExtension(dpy) != 0;
    int fixes_ev = 0, fixes_err = 0;
    bool has_xfixes = XFixesQueryExtension(dpy, &fixes_ev, &fixes_err) != 0;

    x11_grab_buf_t gb;
    memset(&gb, 0, sizeof(gb));
    gb.shminfo.shmid = -1;

    uint8_t *prev_buf = NULL;
    size_t prev_cap = 0;
    int prev_w = 0, prev_h = 0;
    uint32_t prev_stride = 0;
    bool has_prev = false;

    unsigned refresh_step = 0;
    int64_t refresh_us = 0;
    int64_t last_pts_us = 0;
    int64_t next_capture_us = x11_mono_us();

    while (!atomic_load(&cap->stop_req)) {
        bool geometry_changed = false;
        while (XPending(dpy) > 0) {
            XEvent ev;
            XNextEvent(dpy, &ev);
            if (has_rr && (ev.type == rr_ev + RRScreenChangeNotify || ev.type == rr_ev + RRNotify)) {
                XRRUpdateConfiguration(&ev);
                geometry_changed = true;
            }
        }
        if (geometry_changed) {
            tr_display_t now;
            if (resolve_target_display(cap->display_id, &now)) {
                disp = now;
                cap->monitor_hz = disp.refresh_hz > 0 ? disp.refresh_hz : 60;
            }
            screen_w = DisplayWidth(dpy, scr);
            screen_h = DisplayHeight(dpy, scr);
        }

        int fps = atomic_load(&cap->target_fps);
        if (fps <= 0) fps = 60;
        if (fps > 120) fps = 120;
        int64_t interval_us = 1000000LL / (int64_t)fps;

        int64_t now_us = x11_mono_us();
        bool wake_immediate = atomic_exchange(&cap->cursor_dirty, false);
        bool settle_req = atomic_exchange(&cap->settle_req, false);

        int64_t next_due_us = next_capture_us;
        if (has_prev && refresh_us > 0 && refresh_us < next_due_us) {
            next_due_us = refresh_us;
        }

        if (!wake_immediate && !settle_req && has_prev && now_us < next_due_us) {
            int wait_ms = (int)((next_due_us - now_us + 999LL) / 1000LL);
            if (wait_ms > 50) wait_ms = 50;
            struct pollfd pfd = { .fd = cap->wake_fd, .events = POLLIN, .revents = 0 };
            if (cap->wake_fd >= 0 && poll(&pfd, 1, wait_ms) > 0) {
                uint64_t drain = 0;
                ssize_t ign = read(cap->wake_fd, &drain, sizeof(drain));
                (void)ign;
            }
            if (atomic_load(&cap->stop_req)) break;
            continue;
        }

        bool emitted_content = false;
        if (!has_prev || wake_immediate || settle_req || now_us >= next_capture_us) {
            uint64_t packed = atomic_load(&cap->region);
            int reg_x = (int)((packed >> 48) & 0xFFFFu);
            int reg_y = (int)((packed >> 32) & 0xFFFFu);
            int reg_w = (int)((packed >> 16) & 0xFFFFu);
            int reg_h = (int)(packed & 0xFFFFu);

            tr_x11_rect_t rect;
            if (!tr_x11_compute_capture_rect(disp.x, disp.y, disp.width, disp.height,
                                             reg_x, reg_y, reg_w, reg_h,
                                             screen_w, screen_h, &rect)) {
                usleep(16000);
                continue;
            }

            if (!x11_grab_buf_ensure(dpy, scr, shm_ext, &gb, rect.w, rect.h)) {
                usleep(30000);
                continue;
            }

            const uint8_t *pixels = NULL;
            uint32_t stride = 0;

            atomic_store(&g_x11_error_seen, false);
            if (gb.use_shm && gb.img) {
                if (XShmGetImage(dpy, root, gb.img, rect.x, rect.y, AllPlanes) &&
                    !atomic_load(&g_x11_error_seen)) {
                    pixels = (const uint8_t *)gb.img->data;
                    stride = (uint32_t)gb.img->bytes_per_line;
                }
            } else {
                XImage *img = XGetImage(dpy, root, rect.x, rect.y,
                                        (unsigned)rect.w, (unsigned)rect.h,
                                        AllPlanes, ZPixmap);
                if (img) {
                    stride = (uint32_t)rect.w * 4u;
                    size_t size = (size_t)stride * (size_t)rect.h;
                    if (img->bits_per_pixel == 32 && img->bytes_per_line == (int)stride &&
                        img->byte_order == LSBFirst) {
                        memcpy(gb.fallback_buf, img->data, size);
                    } else {
                        for (int y = 0; y < rect.h; ++y) {
                            uint8_t *dst = gb.fallback_buf + (size_t)y * stride;
                            for (int x = 0; x < rect.w; ++x) {
                                unsigned long px = XGetPixel(img, x, y);
                                dst[x * 4 + 0] = (uint8_t)(px & 0xFFu);
                                dst[x * 4 + 1] = (uint8_t)((px >> 8) & 0xFFu);
                                dst[x * 4 + 2] = (uint8_t)((px >> 16) & 0xFFu);
                                dst[x * 4 + 3] = 0xFFu;
                            }
                        }
                    }
                    XDestroyImage(img);
                    pixels = gb.fallback_buf;
                }
            }

            if (pixels) {
                if (has_xfixes && atomic_load(&cap->show_cursor)) {
                    composite_xfixes_cursor(dpy, (uint8_t *)pixels, (int)stride,
                                            rect.x, rect.y, rect.w, rect.h);
                }

                bool changed = !has_prev || tr_x11_frame_changed(
                    prev_buf, prev_w, prev_h, prev_stride,
                    pixels, rect.w, rect.h, stride);

                if (changed) {
                    if (save_prev_frame(&prev_buf, &prev_cap, &prev_w, &prev_h, &prev_stride,
                                        pixels, rect.w, rect.h, stride)) {
                        has_prev = true;
                    }
                    emit_x11_frame(cap, pixels, rect.w, rect.h, stride, 0u, &last_pts_us);
                    refresh_step = 0;
                    refresh_us = x11_mono_us() + tr_refresh_delay_us(0);
                    emitted_content = true;
                }
            }

            next_capture_us = x11_mono_us() + interval_us;
        }

        if (!emitted_content && has_prev) {
            int64_t t_now = x11_mono_us();
            if (settle_req) {
                emit_x11_frame(cap, prev_buf, prev_w, prev_h, prev_stride, 1u, &last_pts_us);
                refresh_step = 1;
                refresh_us = x11_mono_us() + tr_refresh_delay_us(1);
            } else if (refresh_us > 0 && t_now >= refresh_us) {
                uint8_t step_val = (uint8_t)(refresh_step + 1u);
                emit_x11_frame(cap, prev_buf, prev_w, prev_h, prev_stride, step_val, &last_pts_us);
                if (refresh_step < TR_SETTLE_STEPS) ++refresh_step;
                refresh_us = x11_mono_us() + tr_refresh_delay_us(refresh_step);
            }
        }
    }

    free(prev_buf);
    x11_grab_buf_destroy(dpy, &gb);
    XCloseDisplay(dpy);
    atomic_store(&cap->active, false);
    return NULL;
}

int tr_capture_x11_start(tr_capture_t *cap) {
    if (!cap) return -1;
    if (!tr_capture_x11_is_available()) {
        snprintf(cap->startup_error, sizeof(cap->startup_error), "X11 display unavailable");
        return -1;
    }
    cap->use_x11 = true;
    if (pthread_create(&cap->thread, NULL, x11_capture_thread_main, cap) != 0) {
        cap->use_x11 = false;
        return -1;
    }
    cap->started = true;
    return 0;
}

void tr_capture_x11_stop(tr_capture_t *cap) {
    if (!cap || !cap->started) return;
    atomic_store(&cap->stop_req, true);
    atomic_store(&cap->active, false);
    if (cap->wake_fd >= 0) {
        uint64_t one = 1;
        ssize_t ign = write(cap->wake_fd, &one, sizeof(one));
        (void)ign;
    }
    pthread_join(cap->thread, NULL);
    cap->use_x11 = false;
    cap->started = false;
}

#else /* !REMOTEAPP_HAS_X11 */

bool tr_capture_x11_is_available(void) { return false; }
int tr_capture_x11_list_displays(tr_display_t *out, int max_out) { (void)out; (void)max_out; return -1; }
int tr_capture_x11_start(tr_capture_t *cap) { (void)cap; return -1; }
void tr_capture_x11_stop(tr_capture_t *cap) { (void)cap; }

#endif /* REMOTEAPP_HAS_X11 */
