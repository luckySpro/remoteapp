#pragma once

#include "tr_capture.h"

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct {
    int x;
    int y;
    int w;
    int h;
} tr_x11_rect_t;

bool tr_capture_x11_is_available(void);
int  tr_capture_x11_list_displays(tr_display_t *out, int max_out);

/* Compute clipped, even-aligned capture rect in root-window coordinates.
 * region_w == 0 or region_h == 0 selects the full display. Returns false if empty. */
bool tr_x11_compute_capture_rect(int disp_x, int disp_y, int disp_w, int disp_h,
                                 int region_x, int region_y, int region_w, int region_h,
                                 int screen_w, int screen_h,
                                 tr_x11_rect_t *out);

/* Return true if the current BGRA/XRGB frame differs in geometry or pixel data from prev. */
bool tr_x11_frame_changed(const uint8_t *prev, int prev_w, int prev_h, uint32_t prev_stride,
                          const uint8_t *cur, int cur_w, int cur_h, uint32_t cur_stride);

int  tr_capture_x11_start(tr_capture_t *cap);
void tr_capture_x11_stop(tr_capture_t *cap);

#ifdef __cplusplus
}
#endif
