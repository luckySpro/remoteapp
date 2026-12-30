#include "tr_plugins.h"
#include "tr_json.h"
#include "tr_proc.h"
#include "tr_update.h"

#include <dirent.h>
#include <errno.h>
#include <openssl/evp.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>

#ifndef REMOTEAPP_UPDATE_KEY
#define REMOTEAPP_UPDATE_KEY "" /* Development builds have no release key and read an unsigned list. */
#endif

#define CATALOG_URL "https://github.com/luckySpro/remoteapp/releases/download/plugins/plugins.json"
#define PACKAGE_PREFIX "https://github.com/luckySpro/remoteapp/releases/download/"
#define MAX_RUN 8
#define ID_CAP 33

#if defined(__aarch64__)
static const char k_platform[] = "linux-arm64";
#else
static const char k_platform[] = "linux-x64";
#endif

static struct {
    pthread_mutex_t mu;
    char *catalog; /* the signed text */
    char error[160];
    time_t checked;
    bool fetching, working;
    char job[ID_CAP], stage[16], file[600];
    long long size;
    char failed[ID_CAP], reason[160];
} g = {.mu = PTHREAD_MUTEX_INITIALIZER};

static bool valid_id(const char *id) {
    size_t n = id ? strlen(id) : 0;
    return n > 0 && n < ID_CAP && strspn(id, "abcdefghijklmnopqrstuvwxyz0123456789-") == n && id[0] != '-';
}

/* Every path of a plugin starts here: <data>/remoteapp/plugins/<id><suffix> */
static bool plugin_path(char *out, size_t cap, const char *id, const char *suffix) {
    const char *data = getenv("XDG_DATA_HOME"), *home = getenv("HOME");
    int n = data && data[0] == '/' ? snprintf(out, cap, "%s/remoteapp/plugins", data)
            : home && home[0] == '/' ? snprintf(out, cap, "%s/.local/share/remoteapp/plugins", home) : -1;
    if (n <= 0 || (size_t)n >= cap) return false;
    int more = snprintf(out + n, cap - (size_t)n, "%s%s%s", id[0] ? "/" : "", id, suffix);
    return more >= 0 && (size_t)more < cap - (size_t)n;
}

static bool make_dirs(const char *path) {
    char buf[600];
    if (snprintf(buf, sizeof(buf), "%s", path) >= (int)sizeof(buf)) return false;
    for (char *p = buf + 1; ; ++p) {
        if (*p != '/' && *p) continue;
        char end = *p;
        *p = '\0';
        if (mkdir(buf, 0700) != 0 && errno != EEXIST) return false;
        if (!end) return true;
        *p = end;
    }
}

static bool run(const char *const *argv, int timeout_ms) {
    int code = -1;
    return tr_proc_capture(argv, timeout_ms, 65536, true, NULL, NULL, &code) == 0 && code == 0;
}

static bool remove_tree(const char *path) {
    return run((const char *const[]){"rm", "-rf", "--", path, NULL}, 60000);
}

static char *read_file(const char *path, size_t *len) {
    FILE *f = fopen(path, "rb");
    if (!f) return NULL;
    char *buf = malloc(65537);
    *len = buf ? fread(buf, 1, 65536, f) : 0;
    fclose(f);
    if (buf) buf[*len] = '\0';
    return buf;
}

static const tr_jv_t *find_plugin(const tr_jv_t *root, const char *id) {
    const tr_jv_t *all = tr_jv_get(root, "plugins");
    for (size_t i = 0; tr_jv_is_arr(all) && i < tr_jv_len(all); ++i) {
        const tr_jv_t *item = tr_jv_at(all, i);
        const char *own = tr_jv_str(tr_jv_get(item, "id"), NULL);
        if (own && strcmp(own, id) == 0) return item;
    }
    return NULL;
}

static bool hash_matches(const char *path, const char *expected) {
    FILE *f = fopen(path, "rb");
    EVP_MD_CTX *ctx = EVP_MD_CTX_new();
    unsigned char buf[65536], digest[32];
    char hex[65];
    size_t n = 0;
    bool ok = f && ctx && EVP_DigestInit_ex(ctx, EVP_sha256(), NULL) == 1;
    while (ok && (n = fread(buf, 1, sizeof(buf), f)) > 0) ok = EVP_DigestUpdate(ctx, buf, n) == 1;
    ok = ok && !ferror(f) && EVP_DigestFinal_ex(ctx, digest, NULL) == 1;
    for (int i = 0; ok && i < 32; ++i) snprintf(hex + i * 2, 3, "%02x", digest[i]);
    EVP_MD_CTX_free(ctx);
    if (f) fclose(f);
    return ok && expected && strcmp(hex, expected) == 0;
}

static void *fetch_main(void *arg) {
    (void)arg;
    const char *url = getenv("REMOTEAPP_PLUGINS_URL");
    if (!url || !tr_update_is_safe_url(url)) url = CATALOG_URL;
    char *body = NULL, *text = NULL;
    size_t len = 0;
    int code = -1;
    const char *argv[] = {"curl", "-fsSL", "--max-time", "20", "--connect-timeout", "8", "-H", "Cache-Control: no-cache",
                          "--", url, NULL};
    const char *error = "";
    if (tr_proc_capture(argv, 25000, 256 * 1024, false, &body, &len, &code) != 0 || code != 0 || !body) {
        error = "offline";
    } else {
        text = REMOTEAPP_UPDATE_KEY[0] ? tr_update_open_signed(body, len, REMOTEAPP_UPDATE_KEY) : strdup(body);
        tr_jv_t *root = text ? tr_json_parse(text, strlen(text)) : NULL;
        if (!root || !tr_jv_is_arr(tr_jv_get(root, "plugins"))) {
            free(text);
            text = NULL;
            error = "The plugin list is not signed by RemoteApp.";
        }
        tr_json_free(root);
    }
    free(body);
    pthread_mutex_lock(&g.mu);
    if (text) {
        free(g.catalog);
        g.catalog = text;
    }
    snprintf(g.error, sizeof(g.error), "%s", error);
    g.fetching = false;
    pthread_mutex_unlock(&g.mu);
    return NULL;
}

static bool start_thread(void *(*main)(void *), void *arg) {
    pthread_t thread;
    if (pthread_create(&thread, NULL, main, arg) != 0) return false;
    pthread_detach(thread);
    return true;
}

/* Called with the lock held. */
static void refresh_locked(bool force) {
    time_t now = time(NULL);
    if (g.fetching || (!force && g.checked && now - g.checked < (g.error[0] ? 60 : 3600))) return;
    g.checked = now;
    g.fetching = start_thread(fetch_main, NULL);
}

static const char *start_plugin(const char *id) {
    char dir[600], info[620], marker[620];
    if (!plugin_path(dir, sizeof(dir), id, "") || !plugin_path(info, sizeof(info), id, "/plugin.json") ||
        !plugin_path(marker, sizeof(marker), id, ".on")) return "No home folder.";
    size_t len = 0;
    char *text = read_file(info, &len);
    tr_jv_t *root = text ? tr_json_parse(text, len) : NULL;
    free(text);
    const tr_jv_t *cmd = tr_jv_get(root, "run");
    size_t count = tr_jv_is_arr(cmd) ? tr_jv_len(cmd) : 0;
    const char *argv[MAX_RUN + 6] = {"/bin/sh", "-c", "cd \"$1\" && shift && exec \"$@\"", "sh", dir};
    bool ok = count > 0 && count <= MAX_RUN;
    for (size_t i = 0; ok && i < count; ++i) {
        argv[5 + i] = tr_jv_str(tr_jv_at(cmd, i), NULL);
        ok = argv[5 + i] != NULL;
    }
    ok = ok && tr_proc_spawn_detached_check(argv, (const char *const[]){"NODE_OPTIONS", "NODE_PATH", NULL}, 400) == 0;
    tr_json_free(root);
    if (!ok) return "The plugin did not start.";
    FILE *f = fopen(marker, "w");
    if (f) fclose(f);
    return NULL;
}

static void set_stage(const char *stage) {
    pthread_mutex_lock(&g.mu);
    snprintf(g.stage, sizeof(g.stage), "%s", stage);
    pthread_mutex_unlock(&g.mu);
}

static const char *install(const char *id, const tr_jv_t *entry) {
    const char *url = tr_jv_str(tr_jv_get(entry, "url"), "");
    const char *sha = tr_jv_str(tr_jv_get(entry, "sha256"), "");
    if (!tr_update_is_safe_url(url) || (REMOTEAPP_UPDATE_KEY[0] && strncmp(url, PACKAGE_PREFIX, strlen(PACKAGE_PREFIX)) != 0))
        return "The plugin has an unknown address.";
    char root[600], dir[600], fresh[600], file[600], info[620];
    if (!plugin_path(root, sizeof(root), "", "") || !plugin_path(dir, sizeof(dir), id, "") ||
        !plugin_path(fresh, sizeof(fresh), id, ".new") || !plugin_path(file, sizeof(file), id, ".part") ||
        !plugin_path(info, sizeof(info), id, ".new/plugin.json")) return "No home folder.";
    if (!make_dirs(root) || !remove_tree(fresh) || !make_dirs(fresh)) return "The plugin folder cannot be written.";
    unlink(file);
    pthread_mutex_lock(&g.mu);
    snprintf(g.file, sizeof(g.file), "%s", file);
    g.size = (long long)tr_jv_i64(tr_jv_get(entry, "size"), 0);
    pthread_mutex_unlock(&g.mu);
    const char *error = NULL;
    if (!run((const char *const[]){"curl", "-fsSL", "--connect-timeout", "10", "--speed-limit", "500", "--speed-time", "60",
                                   "-o", file, "--", url, NULL}, 3600 * 1000)) error = "The download was interrupted.";
    set_stage("installing");
    if (!error && !hash_matches(file, sha)) error = "The download is damaged.";
    if (!error && !run((const char *const[]){"tar", "-xzf", file, "-C", fresh, "--no-same-owner", NULL}, 120000))
        error = "The package cannot be unpacked.";
    unlink(file);
    if (!error) {
        tr_jb_t jb;
        tr_jb_init(&jb, 256);
        tr_jb_obj_begin(&jb);
        tr_jb_kv_str(&jb, "version", tr_jv_str(tr_jv_get(entry, "version"), ""));
        tr_jb_kv_arr_begin(&jb, "run");
        const tr_jv_t *cmd = tr_jv_get(entry, "run");
        for (size_t i = 0; tr_jv_is_arr(cmd) && i < tr_jv_len(cmd); ++i) tr_jb_str(&jb, tr_jv_str(tr_jv_at(cmd, i), ""));
        tr_jb_arr_end(&jb);
        tr_jb_obj_end(&jb);
        size_t len = 0;
        char *json = tr_jb_take(&jb, &len);
        FILE *f = json ? fopen(info, "wb") : NULL;
        bool written = f && fwrite(json, 1, len, f) == len;
        if (f && fclose(f) != 0) written = false;
        free(json);
        /* The old version stays until the new one is complete. */
        if (!written || !remove_tree(dir) || rename(fresh, dir) != 0) error = "The plugin folder cannot be written.";
    }
    if (error) remove_tree(fresh);
    return error ? error : start_plugin(id);
}

static void *install_main(void *arg) {
    char *id = arg;
    pthread_mutex_lock(&g.mu);
    tr_jv_t *root = g.catalog ? tr_json_parse(g.catalog, strlen(g.catalog)) : NULL;
    pthread_mutex_unlock(&g.mu);
    const tr_jv_t *entry = tr_jv_get(tr_jv_get(find_plugin(root, id), "platforms"), k_platform);
    const char *error = tr_jv_is_obj(entry) ? install(id, entry) : "This plugin is not available for this computer.";
    tr_json_free(root);
    pthread_mutex_lock(&g.mu);
    snprintf(g.failed, sizeof(g.failed), "%s", error ? id : "");
    snprintf(g.reason, sizeof(g.reason), "%s", error ? error : "");
    g.job[0] = g.file[0] = '\0';
    g.working = false;
    pthread_mutex_unlock(&g.mu);
    free(id);
    return NULL;
}

const char *tr_plugins_act(const char *action, const char *id) {
    if (!action) return "Unknown action.";
    if (strcmp(action, "refresh") == 0) {
        pthread_mutex_lock(&g.mu);
        refresh_locked(true);
        pthread_mutex_unlock(&g.mu);
        return NULL;
    }
    if (!valid_id(id)) return "Unknown plugin.";
    char dir[600], marker[620];
    if (!plugin_path(dir, sizeof(dir), id, "") || !plugin_path(marker, sizeof(marker), id, ".on")) return "No home folder.";
    pthread_mutex_lock(&g.mu);
    bool busy = g.working;
    if (!busy) {
        g.failed[0] = '\0';
        if (strcmp(action, "install") == 0) {
            char *copy = strdup(id);
            snprintf(g.job, sizeof(g.job), "%s", id);
            snprintf(g.stage, sizeof(g.stage), "downloading");
            g.size = 0;
            g.working = copy && start_thread(install_main, copy);
            if (!g.working) {
                g.job[0] = '\0';
                free(copy);
            }
        }
    }
    pthread_mutex_unlock(&g.mu);
    if (busy) return "Another plugin is being installed.";
    if (strcmp(action, "install") == 0) return NULL;
    if (strcmp(action, "start") == 0) return start_plugin(id);
    if (strcmp(action, "stopped") == 0) {
        unlink(marker);
        return NULL;
    }
    if (strcmp(action, "remove") == 0) {
        unlink(marker);
        return remove_tree(dir) ? NULL : "The plugin folder cannot be removed.";
    }
    return "Unknown action.";
}

/* Calls each installed plugin with its version, or only those left running. */
static void each_installed(bool enabled_only, void (*visit)(void *, const char *, const char *), void *ctx) {
    char root[600], path[620];
    if (!plugin_path(root, sizeof(root), "", "")) return;
    DIR *d = opendir(root);
    if (!d) return;
    for (struct dirent *e; (e = readdir(d));) {
        if (!valid_id(e->d_name) || !plugin_path(path, sizeof(path), e->d_name, "/plugin.json")) continue;
        size_t len = 0;
        char *text = read_file(path, &len);
        tr_jv_t *info = text ? tr_json_parse(text, len) : NULL;
        const char *version = tr_jv_str(tr_jv_get(info, "version"), NULL);
        if (version && (!enabled_only || (plugin_path(path, sizeof(path), e->d_name, ".on") && access(path, F_OK) == 0)))
            visit(ctx, e->d_name, version);
        tr_json_free(info);
        free(text);
    }
    closedir(d);
}

static void write_version(void *jb, const char *id, const char *version) { tr_jb_kv_str(jb, id, version); }

static void start_one(void *ctx, const char *id, const char *version) {
    (void)ctx;
    (void)version;
    (void)start_plugin(id);
}

void tr_plugins_start_enabled(void) { each_installed(true, start_one, NULL); }

char *tr_plugins_state(size_t *len) {
    tr_jb_t jb;
    tr_jb_init(&jb, 512);
    tr_jb_obj_begin(&jb);
    tr_jb_kv_str(&jb, "platform", k_platform);
    tr_jb_kv_obj_begin(&jb, "installed");
    each_installed(false, write_version, &jb);
    tr_jb_obj_end(&jb);
    pthread_mutex_lock(&g.mu);
    refresh_locked(false);
    tr_jb_kv_bool(&jb, "loading", g.fetching);
    if (g.error[0]) tr_jb_kv_str(&jb, "error", g.error);
    if (g.job[0]) {
        struct stat st;
        double done = g.size > 0 && g.file[0] && stat(g.file, &st) == 0 ? (double)st.st_size / (double)g.size : 0;
        tr_jb_kv_obj_begin(&jb, "job");
        tr_jb_kv_str(&jb, "id", g.job);
        tr_jb_kv_str(&jb, "state", g.stage);
        tr_jb_kv_double(&jb, "progress", done > 1 ? 1 : done);
        tr_jb_obj_end(&jb);
    }
    if (g.failed[0]) {
        tr_jb_kv_obj_begin(&jb, "failed");
        tr_jb_kv_str(&jb, "id", g.failed);
        tr_jb_kv_str(&jb, "error", g.reason);
        tr_jb_obj_end(&jb);
    }
    tr_jb_obj_end(&jb);
    char *rest = tr_jb_take(&jb, NULL);
    /* The list was parsed before it was kept, so it can go in as it is. */
    char *out = NULL;
    int n = rest ? asprintf(&out, "{\"catalog\":%s,%s", g.catalog ? g.catalog : "null", rest + 1) : -1;
    pthread_mutex_unlock(&g.mu);
    free(rest);
    if (n < 0) return NULL;
    *len = (size_t)n;
    return out;
}
