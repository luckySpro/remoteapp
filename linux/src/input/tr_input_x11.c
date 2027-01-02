#ifndef _GNU_SOURCE
#define _GNU_SOURCE
#endif

#include "tr_input_x11.h"
#include "capture/tr_capture_x11.h"

#include <math.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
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

int tr_input_x11_wheel_steps(double *acc, double delta) {
    /* 40 pixels ~= 1 discrete X11 wheel click. Small deltas wait until they add up to one. */
    static const double k_step = 40.0;
    if (!acc || !isfinite(delta) || delta == 0.0) return 0;
    if ((*acc > 0.0) != (delta > 0.0)) *acc = 0.0;
    *acc += delta;
    int steps = (int)(*acc / k_step);
    *acc -= (double)steps * k_step;
    return steps;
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
#include <X11/XKBlib.h>
#include <X11/keysym.h>
#include <X11/extensions/XTest.h>
#include <X11/extensions/Xrandr.h>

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

static void text_slots_ref(void);
static void text_slots_unref(Display *dpy);

/* Follow resolution and monitor changes, and keep the event queue from growing. */
static void handle_pending_events(tr_input_x11_t *x11) {
    Display *dpy = (Display *)x11->dpy;
    bool changed = false;
    while (XPending(dpy) > 0) {
        XEvent ev;
        XNextEvent(dpy, &ev);
        if (x11->rr_event_base >= 0 &&
            (ev.type == x11->rr_event_base + RRScreenChangeNotify ||
             ev.type == x11->rr_event_base + RRNotify)) {
            XRRUpdateConfiguration(&ev);
            changed = true;
        }
    }
    if (changed) refresh_output_geometry(x11);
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
    int rr_err = 0;
    if (XRRQueryExtension(dpy, &x11->rr_event_base, &rr_err)) {
        XRRSelectInput(dpy, DefaultRootWindow(dpy),
                       RRScreenChangeNotifyMask | RRCrtcChangeNotifyMask);
    } else {
        x11->rr_event_base = -1;
    }
    refresh_output_geometry(x11);
    text_slots_ref();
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
        text_slots_unref((Display *)x11->dpy);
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

    handle_pending_events(x11);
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

    Display *dpy = (Display *)x11->dpy;
    int steps_y = tr_input_x11_wheel_steps(&x11->wheel_acc_y, dy);
    int steps_x = tr_input_x11_wheel_steps(&x11->wheel_acc_x, dx);
    if (steps_y != 0) emit_wheel_clicks(dpy, steps_y > 0 ? 5u : 4u, abs(steps_y));
    if (steps_x != 0) emit_wheel_clicks(dpy, steps_x > 0 ? 7u : 6u, abs(steps_x));
    if (steps_x != 0 || steps_y != 0) XFlush(dpy);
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

/* An application looks a key up in the current keyboard map only when it gets round to the event.
 * A keycode therefore keeps its character, and is given a new one only after this long unused. */
#define TEXT_SLOT_REUSE_US 250000LL
#define TEXT_SLOT_MAX 32

/* A spare keycode that carries a character the keyboard layout cannot type. */
typedef struct {
    int     keycode;
    KeySym  keysym; /* NoSymbol = not mapped yet */
    int64_t used_us;
} text_slot_t;

/* The keyboard map belongs to the whole X server, so all sessions share one set of slots. */
static pthread_mutex_t g_slots_mu = PTHREAD_MUTEX_INITIALIZER;
static text_slot_t g_slots[TEXT_SLOT_MAX];
static int g_slot_count = 0;
static int g_slot_users = 0;

static int64_t text_now_us(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (int64_t)ts.tv_sec * 1000000LL + (int64_t)ts.tv_nsec / 1000LL;
}

typedef struct {
    KeySym *syms;
    int     min_kc;
    int     max_kc;
    int     per_kc;
} keymap_t;

static bool keymap_load(Display *dpy, keymap_t *km) {
    memset(km, 0, sizeof(*km));
    XDisplayKeycodes(dpy, &km->min_kc, &km->max_kc);
    km->syms = XGetKeyboardMapping(dpy, (KeyCode)km->min_kc, km->max_kc - km->min_kc + 1, &km->per_kc);
    return km->syms != NULL && km->per_kc > 0;
}

static KeySym keymap_sym(const keymap_t *km, int kc, int level) {
    if (kc < km->min_kc || kc > km->max_kc || level >= km->per_kc) return NoSymbol;
    return km->syms[(kc - km->min_kc) * km->per_kc + level];
}

static bool keymap_is_empty(const keymap_t *km, int kc) {
    for (int level = 0; level < km->per_kc; ++level) {
        if (keymap_sym(km, kc, level) != NoSymbol) return false;
    }
    return true;
}

static int find_slot(KeySym ks) {
    for (int i = 0; i < g_slot_count; ++i) {
        if (g_slots[i].keysym == ks) return i;
    }
    return -1;
}

/* Forget slots that a layout change took over, and adopt the keycodes that are spare now. */
static void sync_text_slots(const keymap_t *km) {
    int kept = 0;
    for (int i = 0; i < g_slot_count; ++i) {
        text_slot_t slot = g_slots[i];
        if (keymap_is_empty(km, slot.keycode)) slot.keysym = NoSymbol;
        else if (slot.keysym == NoSymbol ||
                 keymap_sym(km, slot.keycode, 0) != slot.keysym) continue;
        g_slots[kept++] = slot;
    }
    g_slot_count = kept;
    for (int kc = km->max_kc; kc >= km->min_kc && g_slot_count < TEXT_SLOT_MAX; --kc) {
        if (!keymap_is_empty(km, kc)) continue;
        bool known = false;
        for (int i = 0; i < kept && !known; ++i) known = g_slots[i].keycode == kc;
        if (known) continue;
        g_slots[g_slot_count++] = (text_slot_t){ .keycode = kc };
    }
}

static void text_slots_ref(void) {
    pthread_mutex_lock(&g_slots_mu);
    ++g_slot_users;
    pthread_mutex_unlock(&g_slots_mu);
}

/* The last session to leave hands the borrowed keycodes back. */
static void text_slots_unref(Display *dpy) {
    pthread_mutex_lock(&g_slots_mu);
    if (--g_slot_users > 0) {
        pthread_mutex_unlock(&g_slots_mu);
        return;
    }
    int64_t last = 0;
    bool mapped = false;
    for (int i = 0; i < g_slot_count; ++i) {
        if (g_slots[i].keysym == NoSymbol) continue;
        mapped = true;
        if (g_slots[i].used_us > last) last = g_slots[i].used_us;
    }
    if (mapped) {
        int64_t wait = last + TEXT_SLOT_REUSE_US - text_now_us();
        if (wait > 0) usleep((useconds_t)wait);
        keymap_t km;
        if (keymap_load(dpy, &km)) {
            sync_text_slots(&km);
            KeySym none[2] = { NoSymbol, NoSymbol };
            for (int i = 0; i < g_slot_count; ++i) {
                if (g_slots[i].keysym == NoSymbol) continue;
                XChangeKeyboardMapping(dpy, g_slots[i].keycode, 2, none, 1);
            }
            XSync(dpy, False);
        }
        if (km.syms) XFree(km.syms);
    }
    g_slot_count = 0;
    pthread_mutex_unlock(&g_slots_mu);
}

static KeySym codepoint_keysym(uint32_t cp) {
    if (cp == '\n' || cp == '\r') return XK_Return;
    if (cp == '\t') return XK_Tab;
    if ((cp >= 0x20u && cp <= 0x7Eu) || (cp >= 0xA0u && cp <= 0xFFu)) return (KeySym)cp;
    if (cp < 0xA0u || cp > 0x10FFFFu) return NoSymbol;
    return (KeySym)(0x01000000u | cp);
}

/* Find a real key that types ks with Shift at most. Characters behind AltGr need a slot. */
static KeyCode find_layout_key(const keymap_t *km, KeySym ks, bool *shift) {
    for (int level = 0; level < 2; ++level) {
        for (int kc = km->min_kc; kc <= km->max_kc; ++kc) {
            if (keymap_sym(km, kc, level) != ks) continue;
            bool is_slot = false;
            for (int i = 0; i < g_slot_count && !is_slot; ++i) {
                is_slot = g_slots[i].keycode == kc;
            }
            if (is_slot) continue;
            *shift = level == 1;
            return (KeyCode)kc;
        }
    }
    return 0;
}

static void type_key(Display *dpy, KeyCode kc, KeyCode shift_kc) {
    if (shift_kc) XTestFakeKeyEvent(dpy, shift_kc, True, CurrentTime);
    XTestFakeKeyEvent(dpy, kc, True, CurrentTime);
    XTestFakeKeyEvent(dpy, kc, False, CurrentTime);
    if (shift_kc) XTestFakeKeyEvent(dpy, shift_kc, False, CurrentTime);
}

/* Keys that change what another key types. */
static const uint32_t k_modifier_keys[] = { 29u, 42u, 54u, 56u, 97u, 100u, 125u, 126u };

/* Text arrives as finished characters, so the viewer's held modifiers and Caps Lock must not touch it. */
static void suspend_modifiers(tr_input_x11_t *x11, bool caps, bool suspend) {
    Display *dpy = (Display *)x11->dpy;
    for (size_t i = 0; i < sizeof(k_modifier_keys) / sizeof(k_modifier_keys[0]); ++i) {
        /* Pinch zoom holds the left Ctrl key without the viewer pressing it. */
        if (bit_get(x11->pressed_keys, k_modifier_keys[i]) ||
            (k_modifier_keys[i] == 29u && x11->magnify_synth_ctrl)) {
            XTestFakeKeyEvent(dpy, k_modifier_keys[i] + 8u, suspend ? False : True, CurrentTime);
        }
    }
    if (caps) XkbLockModifiers(dpy, XkbUseCoreKbd, LockMask, suspend ? 0u : LockMask);
}

/* Give slots to as many of the coming characters as fit. Returns how many bytes of text are ready. */
static size_t map_text_batch(Display *dpy, const keymap_t *km, const char *text) {
    bool in_batch[TEXT_SLOT_MAX] = { false };
    bool changed = false;
    size_t len = 0;
    while (text[len]) {
        uint32_t cp = 0;
        size_t adv = decode_utf8_cp(text + len, &cp);
        KeySym ks = codepoint_keysym(cp);
        bool shift = false;
        if (ks != NoSymbol && !find_layout_key(km, ks, &shift)) {
            int slot = find_slot(ks);
            if (slot < 0) {
                for (int i = 0; i < g_slot_count; ++i) {
                    if (in_batch[i]) continue;
                    if (slot < 0 || g_slots[i].used_us < g_slots[slot].used_us) slot = i;
                }
                if (slot < 0 && g_slot_count > 0) break; /* Every slot is taken: type these first. */
                if (slot >= 0) {
                    text_slot_t *s = &g_slots[slot];
                    int64_t wait = s->used_us > 0 ? s->used_us + TEXT_SLOT_REUSE_US - text_now_us() : 0;
                    if (wait > 0) {
                        XFlush(dpy);
                        usleep((useconds_t)wait);
                    }
                    KeySym syms[2] = { ks, ks };
                    XChangeKeyboardMapping(dpy, s->keycode, 2, syms, 1);
                    s->keysym = ks;
                    changed = true;
                }
            }
            if (slot >= 0) in_batch[slot] = true;
        }
        len += adv;
    }
    if (changed) XSync(dpy, False);
    return len;
}

void tr_input_x11_text(tr_input_x11_t *x11, const char *utf8_text) {
    if (!tr_input_x11_is_active(x11) || !utf8_text || !utf8_text[0]) return;
    Display *dpy = (Display *)x11->dpy;
    handle_pending_events(x11);

    pthread_mutex_lock(&g_slots_mu);
    keymap_t km;
    if (!keymap_load(dpy, &km)) {
        if (km.syms) XFree(km.syms);
        pthread_mutex_unlock(&g_slots_mu);
        return;
    }
    sync_text_slots(&km);
    bool unused = false;
    KeyCode shift_kc = find_layout_key(&km, XK_Shift_L, &unused);
    /* A held Caps Lock key keeps letters large. Let go of it for good: only its state matters later. */
    enum { EVDEV_CAPSLOCK = 58u };
    if (bit_get(x11->pressed_keys, EVDEV_CAPSLOCK)) {
        XTestFakeKeyEvent(dpy, EVDEV_CAPSLOCK + 8u, False, CurrentTime);
        bit_set(x11->pressed_keys, EVDEV_CAPSLOCK, false);
    }
    XkbStateRec state;
    bool caps = XkbGetState(dpy, XkbUseCoreKbd, &state) == Success && (state.locked_mods & LockMask);
    suspend_modifiers(x11, caps, true);

    for (const char *p = utf8_text; *p;) {
        const char *end = p + map_text_batch(dpy, &km, p);
        while (p < end) {
            uint32_t cp = 0;
            p += decode_utf8_cp(p, &cp);
            KeySym ks = codepoint_keysym(cp);
            if (ks == NoSymbol) continue;
            bool shift = false;
            KeyCode kc = find_layout_key(&km, ks, &shift);
            if (kc) {
                type_key(dpy, kc, shift ? shift_kc : 0);
                continue;
            }
            int slot = find_slot(ks);
            if (slot < 0) continue;
            type_key(dpy, (KeyCode)g_slots[slot].keycode, 0);
            g_slots[slot].used_us = text_now_us();
        }
        XFlush(dpy);
    }
    suspend_modifiers(x11, caps, false);
    XFlush(dpy);
    XFree(km.syms);
    pthread_mutex_unlock(&g_slots_mu);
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
