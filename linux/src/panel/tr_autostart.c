#include "tr_panel.h"

#include "tr_proc.h"

#include <errno.h>
#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

static const char *const k_systemd_service_name = "remoteapp-host.service";

typedef enum {
    AUTOSTART_SD_UNAVAILABLE = 0,
    AUTOSTART_SD_DISABLED = 1,
    AUTOSTART_SD_ENABLED = 2,
} autostart_sd_state_t;

static autostart_sd_state_t autostart_sd_query(void) {
    if (!tr_proc_find_in_path("systemctl")) return AUTOSTART_SD_UNAVAILABLE;
    const char *argv[] = { "systemctl", "--user", "is-enabled", k_systemd_service_name, NULL };
    char *out = NULL;
    size_t out_len = 0;
    int rc = -1;
    if (tr_proc_capture(argv, 1500, 512, false, &out, &out_len, &rc) != 0 || !out) {
        free(out);
        return AUTOSTART_SD_UNAVAILABLE;
    }
    while (out_len > 0 &&
           (out[out_len - 1] == '\n' || out[out_len - 1] == '\r' ||
            out[out_len - 1] == ' ' || out[out_len - 1] == '\t')) {
        out[--out_len] = '\0';
    }
    autostart_sd_state_t st = AUTOSTART_SD_UNAVAILABLE;
    if (rc == 0 && (strcmp(out, "enabled") == 0 || strcmp(out, "enabled-runtime") == 0)) {
        st = AUTOSTART_SD_ENABLED;
    } else if (strcmp(out, "disabled") == 0 || strcmp(out, "static") == 0 ||
               strcmp(out, "indirect") == 0 || strcmp(out, "masked") == 0 ||
               strcmp(out, "masked-runtime") == 0) {
        st = AUTOSTART_SD_DISABLED;
    }
    free(out);
    return st;
}

static bool autostart_sd_run(const char *action, const char *unit) {
    if (!action || !action[0] || !tr_proc_find_in_path("systemctl")) return false;
    const char *argv[5];
    int argc = 0;
    argv[argc++] = "systemctl";
    argv[argc++] = "--user";
    argv[argc++] = action;
    if (unit && unit[0]) argv[argc++] = unit;
    argv[argc] = NULL;

    char *out = NULL;
    int rc = -1;
    int cap_rc = tr_proc_capture(argv, 3000, 512, true, &out, NULL, &rc);
    free(out);
    return cap_rc == 0 && rc == 0;
}

static bool autostart_desktop_path(char *out, size_t cap) {
    const char *xdg = getenv("XDG_CONFIG_HOME");
    if (xdg && xdg[0]) {
        int n = snprintf(out, cap, "%s/autostart/remoteapp.desktop", xdg);
        return n > 0 && (size_t)n < cap;
    }
    const char *home = getenv("HOME");
    if (!home || !home[0]) return false;
    int n = snprintf(out, cap, "%s/.config/autostart/remoteapp.desktop", home);
    return n > 0 && (size_t)n < cap;
}

static bool autostart_desktop_enabled(void) {
    char path[PATH_MAX];
    if (!autostart_desktop_path(path, sizeof(path))) return false;
    struct stat sb;
    if (stat(path, &sb) != 0 || !S_ISREG(sb.st_mode)) return false;

    FILE *fp = fopen(path, "r");
    if (!fp) return false;
    char line[256];
    bool enabled = true;
    while (fgets(line, sizeof(line), fp)) {
        if (strncmp(line, "Hidden=true", 11) == 0 ||
            strncmp(line, "X-GNOME-Autostart-enabled=false", 31) == 0) {
            enabled = false;
            break;
        }
    }
    fclose(fp);
    return enabled;
}

static void mkdir_parents(const char *dir) {
    char tmp[PATH_MAX];
    int n = snprintf(tmp, sizeof(tmp), "%s", dir);
    if (n <= 0 || (size_t)n >= sizeof(tmp)) return;
    for (char *p = tmp + 1; *p; ++p) {
        if (*p == '/') {
            *p = '\0';
            (void)mkdir(tmp, 0755);
            *p = '/';
        }
    }
    (void)mkdir(tmp, 0755);
}

bool tr_panel_autostart_is_enabled(void) {
    if (autostart_sd_query() == AUTOSTART_SD_ENABLED) return true;
    return autostart_desktop_enabled();
}

bool tr_panel_autostart_set_enabled(bool enable) {
    char path[PATH_MAX];
    bool has_desktop_path = autostart_desktop_path(path, sizeof(path));

    if (!enable) {
        bool ok = true;
        if (has_desktop_path && unlink(path) != 0 && errno != ENOENT) {
            ok = false;
        }
        if (autostart_sd_query() == AUTOSTART_SD_ENABLED) {
            if (!autostart_sd_run("disable", k_systemd_service_name)) {
                ok = false;
            }
        }
        return ok;
    }

    autostart_sd_state_t sd = autostart_sd_query();
    if (sd != AUTOSTART_SD_UNAVAILABLE) {
        (void)autostart_sd_run("daemon-reload", NULL);
        bool ok = autostart_sd_run("reenable", k_systemd_service_name);
        if (!ok) {
            ok = autostart_sd_run("enable", k_systemd_service_name);
        }
        if (ok && has_desktop_path) {
            (void)unlink(path);
        }
        return ok;
    }

    if (!has_desktop_path) return false;
    char dir[PATH_MAX];
    snprintf(dir, sizeof(dir), "%s", path);
    char *slash = strrchr(dir, '/');
    if (slash) {
        *slash = '\0';
        mkdir_parents(dir);
    }
    const char *exec_bin = (access("/usr/bin/remoteapp", X_OK) == 0)
                               ? "/usr/bin/remoteapp"
                               : "remoteapp";
    FILE *fp = fopen(path, "w");
    if (!fp) return false;
    fprintf(fp,
            "[Desktop Entry]\n"
            "Type=Application\n"
            "Name=RemoteApp\n"
            "Exec=%s up\n"
            "X-GNOME-Autostart-enabled=true\n",
            exec_bin);
    fclose(fp);
    return true;
}
