#include "tr_panel.h"

#include "cli/tr_cli.h"
#include "tr_json.h"
#include "tr_panel_browser.h"
#include "tr_proc.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

static bool find_bin_in_path_cb(const char *cmd, void *ctx) {
    (void)ctx;
    return tr_proc_find_in_path(cmd);
}

static bool has_flatpak_app_cb(const char *app_id, void *ctx) {
    (void)ctx;
    return tr_panel_flatpak_app_installed(app_id);
}

static bool fetch_ticket(uint16_t port, char *out, size_t cap, bool *running) {
    int status = 0;
    char *body = NULL;
    size_t len = 0;
    tr_cli_http_err_t err = tr_cli_local_http(port, "POST", "/api/ticket", "{}", 2000, &status, &body, &len);
    *running = err != TR_CLI_HTTP_NOT_RUNNING;
    bool ok = false;
    if (err == TR_CLI_HTTP_OK && status == 200) {
        tr_jv_t *root = tr_json_parse(body, len);
        const char *ticket = tr_jv_str(tr_jv_get(root, "ticket"), NULL);
        if (ticket && ticket[0]) {
            snprintf(out, cap, "%s", ticket);
            ok = true;
        }
        tr_json_free(root);
    }
    free(body);
    return ok;
}

/* A browser window without tabs when one is installed, otherwise the default browser. */
static bool open_window(const char *url) {
    char app_arg[256];
    snprintf(app_arg, sizeof(app_arg), "--app=%s", url);
    const char *size_arg = "--window-size=540,720";

    char *default_desktop = NULL;
    if (tr_proc_find_in_path("xdg-settings")) {
        const char *argv[] = { "xdg-settings", "get", "default-web-browser", NULL };
        int exit_code = -1;
        if (tr_proc_capture(argv, 500, 256, false, &default_desktop, NULL, &exit_code) != 0 || exit_code != 0) {
            free(default_desktop);
            default_desktop = NULL;
        }
    }
    tr_panel_browser_choice_t choice =
        tr_panel_select_app_mode_browser(default_desktop, find_bin_in_path_cb, has_flatpak_app_cb, NULL);
    free(default_desktop);
    if (choice.kind == TR_PANEL_BROWSER_FLATPAK && choice.target) {
        const char *argv[] = { "flatpak", "run", choice.target, app_arg, size_arg, NULL };
        return tr_proc_spawn_detached(argv, NULL) == 0;
    }
    if (choice.kind == TR_PANEL_BROWSER_NATIVE && choice.target) {
        const char *argv[] = { choice.target, app_arg, size_arg, NULL };
        return tr_proc_spawn_detached(argv, NULL) == 0;
    }
    const char *argv[] = { "xdg-open", url, NULL };
    return tr_proc_spawn_detached(argv, NULL) == 0;
}

int tr_panel_run(uint16_t host_port) {
    char ticket[80] = {0};
    bool running = false;
    if (!fetch_ticket(host_port, ticket, sizeof(ticket), &running) && !running) {
        if (tr_cli_cmd_start(0, NULL) != 0) {
            const char *argv[] = { "/proc/self/exe", "up", NULL };
            (void)tr_proc_spawn_detached(argv, NULL);
        }
        for (int i = 0; i < 40 && !ticket[0]; ++i) {
            struct timespec wait = { .tv_nsec = 200000000L };
            nanosleep(&wait, NULL);
            (void)fetch_ticket(host_port, ticket, sizeof(ticket), &running);
        }
    }
    if (!ticket[0]) return tr_cli_fail("The RemoteApp host did not answer. Run 'remoteapp status' for details.");

    /* The ticket works once, for 20 seconds, so the command line of the browser reveals nothing useful. */
    char url[200];
    snprintf(url, sizeof(url), "http://127.0.0.1:%u/host.html#t=%s", (unsigned)host_port, ticket);
    if (!open_window(url)) return tr_cli_fail("No browser found to show the RemoteApp window.");
    return 0;
}
