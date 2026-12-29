#pragma once

#include <stdbool.h>
#include <stdint.h>

/*
 * Open the RemoteApp window: the page /host.html of the local host in a browser app window.
 * Starts the host first when it is not running. Returns 0 on success.
 */
int tr_panel_run(uint16_t host_port);

bool tr_panel_autostart_is_enabled(void);
bool tr_panel_autostart_set_enabled(bool enable);
