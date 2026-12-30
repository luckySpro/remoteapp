#pragma once
#include <string>

// Installs and starts plugins: separate programs of the signed-in user. See web/plugins.js.
// The host may run as a service, so only the window and the tray program use this.
namespace tv::plugins {

// JSON for the window: {catalog, platform, installed: {id: version}, loading, error?, job?, failed?}.
std::string state();

// "refresh", "install" (also updates), "start", "stopped" or "remove". Returns an error or nothing.
std::string act(const std::string &action, const std::string &id);

// Starts the plugins that were left running.
void startEnabled();

} // namespace tv::plugins
