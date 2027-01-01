#include "capture/tr_capture_x11.h"
#include "input/tr_input_x11.h"
#include "apps/tr_apps_x11.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define CHECK(cond)                                                             \
    do {                                                                        \
        if (!(cond)) {                                                          \
            fprintf(stderr, "FAIL %s:%d: %s\n", __FILE__, __LINE__, #cond);     \
            return 1;                                                           \
        }                                                                       \
    } while (0)

int main(void) {
    /* 1. Full display capture rect with even alignment */
    tr_x11_rect_t r;
    CHECK(tr_x11_compute_capture_rect(0, 0, 1920, 1080, 0, 0, 0, 0, 1920, 1080, &r));
    CHECK(r.x == 0 && r.y == 0 && r.w == 1920 && r.h == 1080);

    /* Odd display height is aligned down to even */
    CHECK(tr_x11_compute_capture_rect(0, 0, 1366, 767, 0, 0, 0, 0, 1366, 768, &r));
    CHECK(r.w == 1366 && r.h == 766);

    /* 2. Single-window region on secondary monitor with offset + clipping + even alignment */
    CHECK(tr_x11_compute_capture_rect(1920, 0, 1920, 1080, 100, 50, 801, 601, 3840, 1080, &r));
    CHECK(r.x == 2020 && r.y == 50 && r.w == 800 && r.h == 600);

    /* Region partially outside display gets clamped to display bounds */
    CHECK(tr_x11_compute_capture_rect(0, 0, 1280, 720, -20, 10, 400, 800, 1280, 720, &r));
    CHECK(r.x == 0 && r.y == 10 && r.w == 380 && r.h == 710);

    /* Tiny invalid region falls back to full display */
    CHECK(tr_x11_compute_capture_rect(0, 0, 1280, 720, 10, 10, 4, 4, 1280, 720, &r));
    CHECK(r.x == 0 && r.y == 0 && r.w == 1280 && r.h == 720);

    /* Degenerate screen rejected */
    CHECK(!tr_x11_compute_capture_rect(0, 0, 0, 0, 0, 0, 0, 0, 1920, 1080, &r));

    /* 3. DOM mouse button -> X11 button mapping */
    CHECK(tr_input_x11_dom_button_to_x11(0) == 1u);
    CHECK(tr_input_x11_dom_button_to_x11(1) == 2u);
    CHECK(tr_input_x11_dom_button_to_x11(2) == 3u);
    CHECK(tr_input_x11_dom_button_to_x11(3) == 8u);
    CHECK(tr_input_x11_dom_button_to_x11(4) == 9u);
    CHECK(tr_input_x11_dom_button_to_x11(5) == 0u);

    /* 4. Window ID guard rejects invalid IDs */
    CHECK(tr_apps_x11_focus_window("invalid") != 0);
    CHECK(tr_apps_x11_close_window("win:zzz") != 0);

    /* 5. Frame change detection for damage-driven X11 capture & settle */
    uint8_t frame_a[4 * 2 * 4];
    uint8_t frame_b[4 * 2 * 4];
    memset(frame_a, 0x2A, sizeof(frame_a));
    memset(frame_b, 0x2A, sizeof(frame_b));
    CHECK(tr_x11_frame_changed(NULL, 0, 0, 0, frame_a, 4, 2, 16));
    CHECK(!tr_x11_frame_changed(frame_a, 4, 2, 16, frame_b, 4, 2, 16));
    frame_b[20] ^= 0x01;
    CHECK(tr_x11_frame_changed(frame_a, 4, 2, 16, frame_b, 4, 2, 16));
    /* Geometry change always triggers */
    CHECK(tr_x11_frame_changed(frame_a, 4, 2, 16, frame_a, 2, 2, 8));
    /* Strided comparison ignores trailing row padding */
    uint8_t strided[2 * 20];
    memset(strided, 0x99, sizeof(strided));
    memcpy(strided + 0, frame_a + 0, 16);
    memcpy(strided + 20, frame_a + 16, 16);
    CHECK(!tr_x11_frame_changed(frame_a, 4, 2, 16, strided, 4, 2, 20));
    strided[20 + 4] ^= 0xFF;
    CHECK(tr_x11_frame_changed(frame_a, 4, 2, 16, strided, 4, 2, 20));

    /* 6. Small touchpad deltas add up to clicks instead of each becoming one */
    double acc = 0.0;
    int clicks = 0;
    for (int i = 0; i < 40; ++i) clicks += tr_input_x11_wheel_steps(&acc, 2.0);
    CHECK(clicks == 2);
    acc = 0.0;
    CHECK(tr_input_x11_wheel_steps(&acc, 120.0) == 3);
    CHECK(tr_input_x11_wheel_steps(&acc, -120.0) == -3);
    /* Turning around starts from zero */
    CHECK(tr_input_x11_wheel_steps(&acc, 39.0) == 0);
    CHECK(tr_input_x11_wheel_steps(&acc, -39.0) == 0);
    CHECK(tr_input_x11_wheel_steps(&acc, -1.0) == -1);

    printf("test_x11 passed\n");
    return 0;
}
