#pragma once

#include "tr_input.h"

#include <stdbool.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct tr_input_x11 {
    void    *dpy; /* Display * */
    char     output_name[64];
    int32_t  out_x;
    int32_t  out_y;
    int32_t  out_w;
    int32_t  out_h;
    uint32_t held_buttons;
    uint64_t pressed_keys[4]; /* Linux evdev keycode bitset */
    double   wheel_acc_x;
    double   wheel_acc_y;
    bool     magnify_synth_ctrl;
    bool     active;
    int      rr_event_base; /* -1 when RandR is unavailable */
} tr_input_x11_t;

void tr_input_x11_init(tr_input_x11_t *x11);
bool tr_input_x11_open(tr_input_x11_t *x11, const char *display_id);
void tr_input_x11_set_output(tr_input_x11_t *x11, const char *display_id);
void tr_input_x11_close(tr_input_x11_t *x11);

bool tr_input_x11_is_active(const tr_input_x11_t *x11);
void tr_input_x11_mouse_move(tr_input_x11_t *x11, double norm_x, double norm_y);
void tr_input_x11_mouse_button(tr_input_x11_t *x11, uint32_t button_index, bool down);
void tr_input_x11_mouse_wheel(tr_input_x11_t *x11, double dx, double dy);
void tr_input_x11_magnify(tr_input_x11_t *x11, tr_magnify_phase_t phase,
                          bool has_pos, double norm_x, double norm_y, double amount);
void tr_input_x11_key_evdev(tr_input_x11_t *x11, uint32_t evdev_code, bool down);
void tr_input_x11_text(tr_input_x11_t *x11, const char *utf8_text);
void tr_input_x11_release_all(tr_input_x11_t *x11);

/* Map DOM mouse button index (0..4) to X11 button number (1..9), or 0 if invalid. */
unsigned int tr_input_x11_dom_button_to_x11(uint32_t button_index);

/* Add a pixel delta to the accumulator and return the signed number of whole wheel clicks. */
int tr_input_x11_wheel_steps(double *acc, double delta);

#ifdef __cplusplus
}
#endif
