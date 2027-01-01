#pragma once

#include "tr_apps.h"

#include <stdbool.h>

#ifdef __cplusplus
extern "C" {
#endif

bool tr_apps_x11_available(void);
int  tr_apps_x11_list_windows(tr_app_window_t *out, int max_out);
int  tr_apps_x11_focus_window(const char *id);
int  tr_apps_x11_close_window(const char *id);

#ifdef __cplusplus
}
#endif
