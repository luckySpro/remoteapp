#pragma once

#include <stdbool.h>
#include <stddef.h>

/*
 * Plugins are separate programs, see web/plugins.js. RemoteApp downloads the ones the person picks from a
 * list signed with the release key, checks them, and starts them again after a restart until they are stopped.
 */

/* The list, what is installed and the running download as JSON. Fetches the list in the background. Caller frees. */
char *tr_plugins_state(size_t *len);

/* action: refresh, install, start, stopped or remove. Returns NULL or a reason. */
const char *tr_plugins_act(const char *action, const char *id);

void tr_plugins_start_enabled(void);
