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

    printf("test_x11 passed\n");
    return 0;
}
