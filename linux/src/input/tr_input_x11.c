#ifndef _GNU_SOURCE
#define _GNU_SOURCE
#endif

#include "tr_input_x11.h"
#include "capture/tr_capture_x11.h"

#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

unsigned int tr_input_x11_dom_button_to_x11(uint32_t button_index) {
    switch (button_index) {
        case 0: return 1u; /* Left */
        case 1: return 2u; /* Middle */
        case 2: return 3u; /* Right */
        case 3: return 8u; /* Back */
        case 4: return 9u; /* Forward */
        default: return 0u;
    }
}

void tr_input_x11_init(tr_input_x11_t *x11) {
    if (!x11) return;
    memset(x11, 0, sizeof(*x11));
}

bool tr_input_x11_is_active(const tr_input_x11_t *x11) {
    return x11 && x11->active && x11->dpy != NULL;
}

#ifdef REMOTEAPP_HAS_X11

#include <X11/Xlib.h>
#include <X11/keysym.h>
#include <X11/extensions/XTest.h>

static bool bit_get(const uint64_t bits[4], uint32_t code) {
    if (code >= 256u) return false;
    return (bits[code >> 6] & (1ULL << (code & 63u))) != 0;
}

static void bit_set(uint64_t bits[4], uint32_t code, bool down) {
    if (code >= 256u) return;
    uint64_t m = 1ULL << (code & 63u);
    if (down) bits[code >> 6] |= m;
    else bits[code >> 6] &= ~m;
}

static void refresh_output_geometry(tr_input_x11_t *x11) {
    if (!x11 || !x11->dpy) return;
    Display *dpy = (Display *)x11->dpy;
    int scr = DefaultScreen(dpy);
    x11->out_x = 0;
    x11->out_y = 0;
    x11->out_w = DisplayWidth(dpy, scr);
    x11->out_h = DisplayHeight(dpy, scr);

    tr_display_t list[16];
    int n = tr_capture_x11_list_displays(list, 16);
    if (n <= 0) return;

    const tr_display_t *chosen = NULL;
    const tr_display_t *primary = NULL;
    for (int i = 0; i < n; ++i) {
        if (list[i].primary && !primary) primary = &list[i];
        if (x11->output_name[0] && strcmp(list[i].id, x11->output_name) == 0) {
            chosen = &list[i];
            break;
        }
    }
    if (!chosen) chosen = primary ? primary : &list[0];
    if (chosen && chosen->width > 0 && chosen->height > 0) {
        x11->out_x = chosen->x;
        x11->out_y = chosen->y;
        x11->out_w = chosen->width;
        x11->out_h = chosen->height;
    }
}

bool tr_input_x11_open(tr_input_x11_t *x11, const char *display_id) {
    if (!x11) return false;
    tr_input_x11_init(x11);
    const char *env = getenv("DISPLAY");
    if (!env || !env[0]) return false;

    XInitThreads();
    Display *dpy = XOpenDisplay(NULL);
    if (!dpy) return false;

    int ev = 0, err = 0, maj = 0, min = 0;
    if (!XTestQueryExtension(dpy, &ev, &err, &maj, &min)) {
        XCloseDisplay(dpy);
        return false;
    }

    x11->dpy = dpy;
    if (display_id && display_id[0]) {
        snprintf(x11->output_name, sizeof(x11->output_name), "%s", display_id);
    }
    refresh_output_geometry(x11);
    x11->active = true;
    return true;
}

void tr_input_x11_set_output(tr_input_x11_t *x11, const char *display_id) {
    if (!tr_input_x11_is_active(x11)) return;
    snprintf(x11->output_name, sizeof(x11->output_name), "%s",
             (display_id && display_id[0]) ? display_id : "");
    refresh_output_geometry(x11);
}

void tr_input_x11_close(tr_input_x11_t *x11) {
    if (!x11) return;
    tr_input_x11_release_all(x11);
    if (x11->dpy) {
        XFlush((Display *)x11->dpy);
        XCloseDisplay((Display *)x11->dpy);
        x11->dpy = NULL;
    }
    x11->active = false;
}

void tr_input_x11_mouse_move(tr_input_x11_t *x11, double norm_x, double norm_y) {
    if (!tr_input_x11_is_active(x11)) return;
    if (!isfinite(norm_x)) norm_x = 0.0;
    if (!isfinite(norm_y)) norm_y = 0.0;
    if (norm_x < 0.0) norm_x = 0.0;
    if (norm_x > 1.0) norm_x = 1.0;
    if (norm_y < 0.0) norm_y = 0.0;
    if (norm_y > 1.0) norm_y = 1.0;

    int w = x11->out_w > 1 ? x11->out_w : 1;
    int h = x11->out_h > 1 ? x11->out_h : 1;
    int px = x11->out_x + (int)lround(norm_x * (double)(w - 1));
    int py = x11->out_y + (int)lround(norm_y * (double)(h - 1));

    Display *dpy = (Display *)x11->dpy;
    XTestFakeMotionEvent(dpy, -1, px, py, CurrentTime);
    XFlush(dpy);
}

void tr_input_x11_mouse_button(tr_input_x11_t *x11, uint32_t button_index, bool down) {
    if (!tr_input_x11_is_active(x11) || button_index > 4u) return;
    unsigned int btn = tr_input_x11_dom_button_to_x11(button_index);
    if (btn == 0u) return;

    uint32_t bit = 1u << button_index;
    bool already = (x11->held_buttons & bit) != 0u;
    if (down == already) return;
    if (down) x11->held_buttons |= bit;
    else x11->held_buttons &= ~bit;

    Display *dpy = (Display *)x11->dpy;
    XTestFakeButtonEvent(dpy, btn, down ? True : False, CurrentTime);
    XFlush(dpy);
}

static void emit_wheel_clicks(Display *dpy, unsigned int btn, int steps) {
    if (steps > 12) steps = 12;
    for (int i = 0; i < steps; ++i) {
        XTestFakeButtonEvent(dpy, btn, True, CurrentTime);
        XTestFakeButtonEvent(dpy, btn, False, CurrentTime);
    }
}

void tr_input_x11_mouse_wheel(tr_input_x11_t *x11, double dx, double dy) {
    if (!tr_input_x11_is_active(x11)) return;
    if (!isfinite(dx)) dx = 0.0;
    if (!isfinite(dy)) dy = 0.0;
    if (dx == 0.0 && dy == 0.0) return;

    /* Accumulate fractional wheel deltas; 40 units ~= 1 discrete X11 wheel click. */
    static const double k_step = 40.0;
    Display *dpy = (Display *)x11->dpy;
    bool sent = false;

    if (dy != 0.0) {
        x11->wheel_acc_y += dy;
        int steps = (int)(fabs(x11->wheel_acc_y) / k_step);
        if (steps == 0 && fabs(dy) >= 1.0) {
            steps = 1;
            x11->wheel_acc_y = 0.0;
        } else if (steps > 0) {
            x11->wheel_acc_y -= (x11->wheel_acc_y > 0.0 ? 1.0 : -1.0) * (double)steps * k_step;
        }
        if (steps > 0) {
            emit_wheel_clicks(dpy, dy > 0.0 ? 5u : 4u, steps);
            sent = true;
        }
    }
    if (dx != 0.0) {
        x11->wheel_acc_x += dx;
        int steps = (int)(fabs(x11->wheel_acc_x) / k_step);
        if (steps == 0 && fabs(dx) >= 1.0) {
            steps = 1;
            x11->wheel_acc_x = 0.0;
        } else if (steps > 0) {
            x11->wheel_acc_x -= (x11->wheel_acc_x > 0.0 ? 1.0 : -1.0) * (double)steps * k_step;
        }
        if (steps > 0) {
            emit_wheel_clicks(dpy, dx > 0.0 ? 7u : 6u, steps);
            sent = true;
        }
    }
    if (sent) XFlush(dpy);
}

void tr_input_x11_key_evdev(tr_input_x11_t *x11, uint32_t evdev_code, bool down) {
    if (!tr_input_x11_is_active(x11) || evdev_code == 0u || evdev_code >= 248u) return;
    /* Standard Linux Xorg evdev XKB mapping: x11_keycode = evdev_keycode + 8. */
    unsigned int xkc = evdev_code + 8u;
    bit_set(x11->pressed_keys, evdev_code, down);

    Display *dpy = (Display *)x11->dpy;
    XTestFakeKeyEvent(dpy, xkc, down ? True : False, CurrentTime);
    XFlush(dpy);
}

void tr_input_x11_magnify(tr_input_x11_t *x11, tr_magnify_phase_t phase,
                          bool has_pos, double norm_x, double norm_y, double amount) {
    if (!tr_input_x11_is_active(x11)) return;
    enum { EVDEV_LEFTCTRL = 29u };

    if (phase == TR_MAGNIFY_END) {
        if (x11->magnify_synth_ctrl) {
            if (!bit_get(x11->pressed_keys, EVDEV_LEFTCTRL)) {
                XTestFakeKeyEvent((Display *)x11->dpy, EVDEV_LEFTCTRL + 8u, False, CurrentTime);
                XFlush((Display *)x11->dpy);
            }
            x11->magnify_synth_ctrl = false;
        }
        return;
    }

    if (has_pos && isfinite(norm_x) && isfinite(norm_y)) {
        tr_input_x11_mouse_move(x11, norm_x, norm_y);
    }
    if (!x11->magnify_synth_ctrl && !bit_get(x11->pressed_keys, EVDEV_LEFTCTRL)) {
        XTestFakeKeyEvent((Display *)x11->dpy, EVDEV_LEFTCTRL + 8u, True, CurrentTime);
        XFlush((Display *)x11->dpy);
        x11->magnify_synth_ctrl = true;
    }
    if (isfinite(amount) && amount != 0.0) {
        tr_input_x11_mouse_wheel(x11, 0.0, -amount * 120.0);
    }
}

static size_t decode_utf8_cp(const char *s, uint32_t *out_cp) {
    unsigned char c = (unsigned char)s[0];
    if (c < 0x80) {
        *out_cp = c;
        return 1;
    }
    if ((c & 0xE0) == 0xC0 && s[1]) {
        *out_cp = ((uint32_t)(c & 0x1F) << 6) | (uint32_t)(s[1] & 0x3F);
        return 2;
    }
    if ((c & 0xF0) == 0xE0 && s[1] && s[2]) {
        *out_cp = ((uint32_t)(c & 0x0F) << 12) | ((uint32_t)(s[1] & 0x3F) << 6) |
                  (uint32_t)(s[2] & 0x3F);
        return 3;
    }
    if ((c & 0xF8) == 0xF0 && s[1] && s[2] && s[3]) {
        *out_cp = ((uint32_t)(c & 0x07) << 18) | ((uint32_t)(s[1] & 0x3F) << 12) |
                  ((uint32_t)(s[2] & 0x3F) << 6) | (uint32_t)(s[3] & 0x3F);
        return 4;
    }
    *out_cp = 0;
    return 1;
}

static KeyCode find_unused_keycode(Display *dpy) {
    int min_kc = 0, max_kc = 0;
    XDisplayKeycodes(dpy, &min_kc, &max_kc);
    int syms_per_kc = 0;
    KeySym *map = XGetKeyboardMapping(dpy, (KeyCode)min_kc, max_kc - min_kc + 1, &syms_per_kc);
    if (!map) return 0;

    KeyCode found = 0;
    for (int kc = max_kc; kc >= min_kc; --kc) {
        bool empty = true;
        int idx = (kc - min_kc) * syms_per_kc;
        for (int s = 0; s < syms_per_kc; ++s) {
            if (map[idx + s] != NoSymbol) {
                empty = false;
                break;
            }
        }
        if (empty) {
            found = (KeyCode)kc;
            break;
        }
    }
    XFree(map);
    return found;
}

void tr_input_x11_text(tr_input_x11_t *x11, const char *utf8_text) {
    if (!tr_input_x11_is_active(x11) || !utf8_text || !utf8_text[0]) return;
    Display *dpy = (Display *)x11->dpy;
    KeyCode shift_kc = XKeysymToKeycode(dpy, XK_Shift_L);
    KeyCode scratch_kc = 0;

    for (const char *p = utf8_text; *p;) {
        uint32_t cp = 0;
        size_t adv = decode_utf8_cp(p, &cp);
        p += adv;
        if (cp == 0) continue;

        KeySym ks = NoSymbol;
        if (cp == '\n' || cp == '\r') ks = XK_Return;
        else if (cp == '\t') ks = XK_Tab;
        else if (cp >= 0x20u && cp <= 0x7Eu) ks = (KeySym)cp;
        else if (cp >= 0xA0u && cp <= 0xFFu) ks = (KeySym)cp;
        else ks = (KeySym)(0x01000000u | cp);

        KeyCode kc = XKeysymToKeycode(dpy, ks);
        if (kc != 0) {
            int syms_per_kc = 0;
            KeySym *syms = XGetKeyboardMapping(dpy, kc, 1, &syms_per_kc);
            bool need_shift = false;
            if (syms) {
                if (syms_per_kc >= 2 && syms[0] != ks && syms[1] == ks) {
                    need_shift = true;
                }
                XFree(syms);
            }
            if (need_shift && shift_kc) {
                XTestFakeKeyEvent(dpy, shift_kc, True, CurrentTime);
            }
            XTestFakeKeyEvent(dpy, kc, True, CurrentTime);
            XTestFakeKeyEvent(dpy, kc, False, CurrentTime);
            if (need_shift && shift_kc) {
                XTestFakeKeyEvent(dpy, shift_kc, False, CurrentTime);
            }
        } else {
            if (scratch_kc == 0) scratch_kc = find_unused_keycode(dpy);
            if (scratch_kc != 0) {
                KeySym syms[2] = { ks, ks };
                XChangeKeyboardMapping(dpy, scratch_kc, 2, syms, 1);
                XSync(dpy, False);
                XTestFakeKeyEvent(dpy, scratch_kc, True, CurrentTime);
                XTestFakeKeyEvent(dpy, scratch_kc, False, CurrentTime);
                XSync(dpy, False);
            }
        }
    }

    if (scratch_kc != 0) {
        KeySym empty[2] = { NoSymbol, NoSymbol };
        XChangeKeyboardMapping(dpy, scratch_kc, 2, empty, 1);
    }
    XFlush(dpy);
}

void tr_input_x11_release_all(tr_input_x11_t *x11) {
    if (!tr_input_x11_is_active(x11)) return;
    Display *dpy = (Display *)x11->dpy;
    bool sent = false;

    for (uint32_t idx = 0; idx <= 4u; ++idx) {
        if (x11->held_buttons & (1u << idx)) {
            unsigned int btn = tr_input_x11_dom_button_to_x11(idx);
            if (btn) {
                XTestFakeButtonEvent(dpy, btn, False, CurrentTime);
                sent = true;
            }
        }
    }
    x11->held_buttons = 0u;

    if (x11->magnify_synth_ctrl) {
        if (!bit_get(x11->pressed_keys, 29u)) {
            XTestFakeKeyEvent(dpy, 29u + 8u, False, CurrentTime);
            sent = true;
        }
        x11->magnify_synth_ctrl = false;
    }

    for (uint32_t code = 1u; code < 248u; ++code) {
        if (bit_get(x11->pressed_keys, code)) {
            XTestFakeKeyEvent(dpy, code + 8u, False, CurrentTime);
            bit_set(x11->pressed_keys, code, false);
            sent = true;
        }
    }

    x11->wheel_acc_x = 0.0;
    x11->wheel_acc_y = 0.0;
    if (sent) XFlush(dpy);
}

#else /* !REMOTEAPP_HAS_X11 */

bool tr_input_x11_open(tr_input_x11_t *x11, const char *display_id) {
    (void)x11; (void)display_id; return false;
}
void tr_input_x11_set_output(tr_input_x11_t *x11, const char *display_id) {
    (void)x11; (void)display_id;
}
void tr_input_x11_close(tr_input_x11_t *x11) { (void)x11; }
void tr_input_x11_mouse_move(tr_input_x11_t *x11, double nx, double ny) {
    (void)x11; (void)nx; (void)ny;
}
void tr_input_x11_mouse_button(tr_input_x11_t *x11, uint32_t b, bool d) {
    (void)x11; (void)b; (void)d;
}
void tr_input_x11_mouse_wheel(tr_input_x11_t *x11, double dx, double dy) {
    (void)x11; (void)dx; (void)dy;
}
void tr_input_x11_magnify(tr_input_x11_t *x11, tr_magnify_phase_t p,
                          bool hp, double nx, double ny, double a) {
    (void)x11; (void)p; (void)hp; (void)nx; (void)ny; (void)a;
}
void tr_input_x11_key_evdev(tr_input_x11_t *x11, uint32_t c, bool d) {
    (void)x11; (void)c; (void)d;
}
void tr_input_x11_text(tr_input_x11_t *x11, const char *t) { (void)x11; (void)t; }
void tr_input_x11_release_all(tr_input_x11_t *x11) { (void)x11; }

#endif /* REMOTEAPP_HAS_X11 */
