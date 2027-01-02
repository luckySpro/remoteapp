#include "host/tr_host_internal.h"
#include "host/tr_plugins.h"
#include "host/tr_tailscale_proxy_peer.h"
#include "tr_json.h"
#include "tr_settings.h"
#include "wol/tr_wol.h"

#undef NDEBUG
#include <arpa/inet.h>
#include <assert.h>
#include <netinet/in.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <unistd.h>

void tr_transfer_clipboard_begin(tr_transfer_t *t) { (void)t; }
void tr_transfer_clipboard_suppress(tr_transfer_t *t) { (void)t; }
void tr_transfer_download(tr_transfer_t *t, tailhttp_conn_t *conn, const tailhttp_req_t *req) {
    (void)t; (void)req;
    tailhttp_send_error(conn, 404, "File is no longer available.", NULL, false);
}

static bool g_trusted_proxy = true;

bool tr_tailscale_is_trusted_loopback_proxy(const char *peer_ip, uint16_t peer_port,
                                            uint16_t server_port) {
    (void)peer_ip;
    (void)peer_port;
    (void)server_port;
    return g_trusted_proxy;
}

/* Minimal stubs for non-/api/peers host symbols referenced by tr_host_http.c */
bool tr_host_screen_locker_running(void) { return false; }

uint64_t tr_host_now_ms(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (uint64_t)ts.tv_sec * 1000 + (uint64_t)ts.tv_nsec / 1000000;
}
int tr_host_generate_direct_token(char *out, size_t cap) {
    snprintf(out, cap, "A3K9M7");
    return 0;
}
bool tr_host_direct_token_matches(const char *candidate, const char *expected) {
    return candidate && expected && strcmp(candidate, expected) == 0;
}
void tr_host_refresh_idle_inhibit_locked(tr_host_t *host) { (void)host; }
void tr_host_sync_sleep_inhibit(tr_host_t *host) { (void)host; }
void tr_host_sync_direct_mdns(tr_host_t *host) { (void)host; }
bool tr_host_detach_session_locked(tr_host_t *host, tr_session_t *s) { (void)host; (void)s; return false; }
void tr_host_wake_reaper(tr_host_t *host) { (void)host; }
bool tr_host_update_idle_state_locked(tr_host_t *host) { (void)host; return false; }
void tr_host_reap_stale_sessions(tr_host_t *host) { (void)host; }
void tr_host_teardown_session_resources(tr_session_t *s) { (void)s; }
int tr_capture_list_displays_cached(tr_display_t *out, int max_out) { (void)out; (void)max_out; return 0; }
tr_capture_backend_t tr_capture_detect_backend(void) { return TR_CAPTURE_BACKEND_NONE; }
bool tr_capture_display_hdr(const tr_display_t *display) { (void)display; return false; }
bool tr_stylus_uinput_available(void) { return false; }
bool tr_encoder_supports_hdr10(void) { return false; }
bool tr_encoder_supports_hevc(void) { return false; }
bool tr_capture_supports_virtual_display(void) { return false; }
tr_portal_vdisp_caps_t tr_portal_detect_vdisp_caps(void) {
    tr_portal_vdisp_caps_t c = {0};
    return c;
}
void tr_host_format_direct_share_url(const char *ip, uint16_t port, const char *token, char *out, size_t cap) {
    snprintf(out, cap, "http://%s:%u/?token=%s", ip, (unsigned)port, token);
}
static bool g_autostart;
bool tr_panel_autostart_is_enabled(void) { return g_autostart; }
bool tr_panel_autostart_set_enabled(bool enable) { g_autostart = enable; return true; }
void tr_host_write_display_json(tr_jb_t *jb, const tr_display_t *d, bool hdr, tr_capture_backend_t backend, bool reconnect) {
    (void)jb; (void)d; (void)hdr; (void)backend; (void)reconnect;
}
void tailrtc_get_stats(tailrtc_t *rtc, tailrtc_stats_t *out) {
    (void)rtc;
    if (out) memset(out, 0, sizeof(*out));
}
const char *tr_update_platform_key(void) { return NULL; }
const char *tr_plugins_act(const char *action, const char *id) { (void)action; (void)id; return NULL; }
char *tr_plugins_state(size_t *len) { *len = 2; return strdup("{}"); }
void tr_host_handle_unlock(tr_host_t *host, tailhttp_conn_t *conn, const tailhttp_req_t *req) {
    (void)host; (void)req;
    tailhttp_send_json(conn, 200, "{}", 2, NULL);
}

void tr_host_handle_offer(tr_host_t *h, tailhttp_conn_t *c, const tailhttp_req_t *r, bool d, uint64_t g) {
    (void)h; (void)r; (void)d; (void)g;
    tailhttp_send_error(c, 400, "stub", NULL, false);
}
void tr_host_handle_control_state(tr_host_t *h, tailhttp_conn_t *c, const tailhttp_req_t *r, bool d) {
    (void)h; (void)r; (void)d;
    tailhttp_send_json(c, 200, "{}", 2, NULL);
}
void tr_host_handle_session_routes(tr_host_t *h, tailhttp_conn_t *c, const tailhttp_req_t *r, bool d) {
    (void)h; (void)r; (void)d;
    tailhttp_send_error(c, 404, "stub", NULL, false);
}
void tr_host_handle_displays(tr_host_t *h, tailhttp_conn_t *c, const tailhttp_req_t *r, bool direct) {
    (void)direct;
    (void)h; (void)r;
    tailhttp_send_error(c, 404, "stub", NULL, false);
}
void tr_host_handle_drop_target(tr_host_t *h, tailhttp_conn_t *c, const tailhttp_req_t *r) {
    (void)h; (void)r;
    tailhttp_send_error(c, 404, "stub", NULL, false);
}
void tr_host_handle_clipboard(tr_host_t *h, tailhttp_conn_t *c, const tailhttp_req_t *r) {
    (void)h; (void)r;
    tailhttp_send_error(c, 404, "stub", NULL, false);
}
void tr_host_handle_upload(tr_host_t *h, tailhttp_conn_t *c, const tailhttp_req_t *r) {
    (void)h; (void)r;
    tailhttp_send_error(c, 404, "stub", NULL, false);
}

typedef struct {
    int status;
    int discovery_complete;
    char body[4096];
} http_reply_t;

static http_reply_t send_http(uint16_t port, const char *raw_req) {
    http_reply_t rep;
    memset(&rep, 0, sizeof(rep));

    int fd = socket(AF_INET, SOCK_STREAM, 0);
    assert(fd >= 0);

    struct sockaddr_in addr;
    memset(&addr, 0, sizeof(addr));
    addr.sin_family = AF_INET;
    addr.sin_port = htons(port);
    assert(inet_pton(AF_INET, "127.0.0.1", &addr.sin_addr) == 1);
    assert(connect(fd, (struct sockaddr *)&addr, sizeof(addr)) == 0);

    size_t len = strlen(raw_req);
    size_t off = 0;
    while (off < len) {
        ssize_t n = write(fd, raw_req + off, len - off);
        assert(n > 0);
        off += (size_t)n;
    }

    char buf[8192];
    size_t total = 0;
    while (total + 1 < sizeof(buf)) {
        ssize_t n = read(fd, buf + total, sizeof(buf) - 1 - total);
        if (n <= 0) break;
        total += (size_t)n;
    }
    buf[total] = '\0';
    close(fd);

    rep.discovery_complete = strstr(buf, "X-Discovery-Complete: 1\r\n") ? 1 :
                             strstr(buf, "X-Discovery-Complete: 0\r\n") ? 0 : -1;
    char *sp = strchr(buf, ' ');
    if (sp) rep.status = atoi(sp + 1);
    char *sep = strstr(buf, "\r\n\r\n");
    if (sep) {
        snprintf(rep.body, sizeof(rep.body), "%s", sep + 4);
    }
    return rep;
}

static void assert_peer_row_json(const char *body) {
    tr_jv_t *arr = tr_json_parse(body, strlen(body));
    assert(tr_jv_is_arr(arr));
    assert(tr_jv_len(arr) == 2);
    const tr_jv_t *legacy = tr_jv_at(arr, 0);
    const tr_jv_t *row = tr_jv_at(arr, 1);
    if (strcmp(tr_jv_str(tr_jv_get(row, "id"), ""), "peer-1") != 0) {
        const tr_jv_t *tmp = row;
        row = legacy;
        legacy = tmp;
    }
    assert(tr_jv_is_obj(row));
    assert(strcmp(tr_jv_str(tr_jv_get(row, "id"), ""), "peer-1") == 0);
    assert(strcmp(tr_jv_str(tr_jv_get(row, "deviceId"), ""), "0123456789abcdef0123456789abcdef") == 0);
    assert(strcmp(tr_jv_str(tr_jv_get(row, "name"), ""), "Studio") == 0);
    assert(strcmp(tr_jv_str(tr_jv_get(row, "dns"), ""), "studio.ts.net") == 0);
    assert(strcmp(tr_jv_str(tr_jv_get(row, "os"), ""), "macOS") == 0);
    assert(strcmp(tr_jv_str(tr_jv_get(row, "url"), ""), "https://studio.ts.net:7543") == 0);
    assert(strcmp(tr_jv_str(tr_jv_get(row, "deviceType"), ""), "desktop") == 0);
    assert(tr_jv_bool(tr_jv_get(row, "available"), true) == false);
    assert(tr_jv_bool(tr_jv_get(row, "canWake"), false) == true);
    assert(tr_jv_bool(tr_jv_get(row, "viewing"), true) == false);

    assert(tr_jv_is_obj(legacy));
    assert(strcmp(tr_jv_str(tr_jv_get(legacy, "id"), ""), "peer-legacy") == 0);
    assert(tr_jv_get(legacy, "deviceId") == NULL);
    tr_json_free(arr);
}

static double precise_ms(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (double)ts.tv_sec * 1000 + (double)ts.tv_nsec / 1000000;
}

static atomic_int probe_count;
static void *slow_tls_peer(void *arg) {
    int listener = *(int *)arg;
    for (;;) {
        int fd = accept(listener, NULL, NULL);
        if (fd < 0) break;
        atomic_fetch_add(&probe_count, 1);
        usleep(300000);
        close(fd);
    }
    return NULL;
}
typedef struct { uint16_t port; const char *request; const char *last_seen; } peer_call_t;
static void *concurrent_peers(void *arg) {
    peer_call_t *call = arg;
    http_reply_t reply = send_http(call->port, call->request);
    assert(reply.status == 200);
    assert_peer_row_json(reply.body);
    tr_jv_t *json = tr_json_parse(reply.body, strlen(reply.body));
    const tr_jv_t *r0 = tr_jv_at(json, 0);
    const tr_jv_t *r1 = tr_jv_at(json, 1);
    const tr_jv_t *studio = strcmp(tr_jv_str(tr_jv_get(r0, "id"), ""), "peer-1") == 0 ? r0 : r1;
    assert(strcmp(tr_jv_str(tr_jv_get(studio, "lastSeen"), ""), call->last_seen) == 0);
    tr_json_free(json);
    return NULL;
}

void tr_host_handle_apps(tr_host_t *host, tailhttp_conn_t *conn, const tailhttp_req_t *req) {
    (void)host;
    (void)conn;
    (void)req;
}

static http_reply_t ask(uint16_t port, const char *method, const char *path, bool local, const char *ip,
                        const char *cookie, const char *body) {
    char req[1024];
    char host[64];
    if (local) snprintf(host, sizeof(host), "127.0.0.1:%u", port);
    else snprintf(host, sizeof(host), "linux.ts.net:7543");
    int n = snprintf(req, sizeof(req), "%s %s HTTP/1.1\r\nHost: %s\r\nOrigin: %s://%s\r\n", method, path, host,
                     local ? "http" : "https", host);
    if (local) n += snprintf(req + n, sizeof(req) - (size_t)n, TR_LOCAL_KEY_HEADER ": "
                             "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef\r\n");
    if (ip) n += snprintf(req + n, sizeof(req) - (size_t)n, "X-Forwarded-For: %s\r\n", ip);
    if (cookie) n += snprintf(req + n, sizeof(req) - (size_t)n, "Cookie: ra_auth=%s\r\n", cookie);
    snprintf(req + n, sizeof(req) - (size_t)n, "Content-Length: %zu\r\nConnection: close\r\n\r\n%s",
             strlen(body), body);
    return send_http(port, req);
}

static void test_password_access(tr_host_t *host, uint16_t port) {
    const char *phone = "100.64.0.9";
    /* Password-free is the default for Tailscale; it cannot be turned off before a password exists. */
    assert(ask(port, "GET", "/api/clipboard", false, phone, NULL, "").status == 404);
    assert(ask(port, "POST", "/api/direct", true, NULL, NULL, "{\"tailnetOpen\":false}").status == 400);
    assert(ask(port, "POST", "/api/direct", true, NULL, NULL, "{\"password\":\"short\"}").status == 400);
    assert(ask(port, "POST", "/api/direct", false, phone, NULL, "{\"tailnetOpen\":true}").status == 403);

    http_reply_t set = ask(port, "POST", "/api/direct", true, NULL, NULL,
                           "{\"password\":\"correct horse\",\"tailnetOpen\":false}");
    assert(set.status == 200 && strstr(set.body, "\"passwordSet\":true") && strstr(set.body, "\"chosen\":true"));
    assert(strlen(host->direct_token) == 32 && !strstr(host->password, "correct"));

    assert(ask(port, "GET", "/api/clipboard", false, phone, NULL, "").status == 401);
    assert(ask(port, "POST", "/api/offer", false, phone, NULL, "{}").status == 401);
    /* Computers can still find and wake each other. */
    assert(ask(port, "GET", "/api/device", false, phone, NULL, "").status != 401);
    assert(ask(port, "POST", "/api/auth", false, phone, NULL, "{\"token\":\"wrong horse\"}").status == 401);
    assert(ask(port, "POST", "/api/auth", false, phone, NULL, "{\"token\":\"correct horse\"}").status == 200);
    assert(ask(port, "GET", "/api/clipboard", false, phone, host->direct_token, "").status == 404);
    /* The local window never needs it. */
    assert(ask(port, "GET", "/api/clipboard", true, NULL, NULL, "").status == 404);

    /* Guessing is stopped per device. */
    for (int i = 0; i < 5; ++i)
        assert(ask(port, "POST", "/api/auth", false, "100.64.0.10", NULL, "{\"token\":\"wrong horse\"}").status == 401);
    assert(ask(port, "POST", "/api/auth", false, "100.64.0.10", NULL, "{\"token\":\"correct horse\"}").status == 429);

    /* A new password signs the old browser out, and the choice survives a restart. */
    char old[65];
    snprintf(old, sizeof(old), "%s", host->direct_token);
    assert(ask(port, "POST", "/api/direct", true, NULL, NULL, "{\"password\":\"battery staple\"}").status == 200);
    assert(ask(port, "GET", "/api/clipboard", false, phone, old, "").status == 401);
    tr_direct_settings_t saved;
    tr_settings_load_direct(&saved);
    assert(saved.chosen && !saved.tailnet_open && tr_password_matches("battery staple", saved.password));
    assert(!tr_password_matches("correct horse", saved.password));

    assert(ask(port, "POST", "/api/direct", true, NULL, NULL, "{\"tailnetOpen\":true}").status == 200);
    assert(ask(port, "GET", "/api/clipboard", false, phone, NULL, "").status == 404);
    snprintf(host->direct_token, sizeof(host->direct_token), "A3K9M7");
    host->password[0] = '\0';
}

static http_reply_t ask_without_key(uint16_t port, const char *method, const char *path, const char *origin, const char *body) {
    char req[1024];
    snprintf(req, sizeof(req), "%s %s HTTP/1.1\r\nHost: 127.0.0.1:%u\r\nOrigin: %s\r\n"
             "Content-Length: %zu\r\nConnection: close\r\n\r\n%s", method, path, port, origin, strlen(body), body);
    return send_http(port, req);
}

/** The local window trades a single-use ticket for the local key. */
static void test_window_ticket(tr_host_t *host, uint16_t port) {
    http_reply_t made = ask(port, "POST", "/api/ticket", true, NULL, NULL, "{}");
    const char *at = strstr(made.body, "\"ticket\":\"");
    assert(made.status == 200 && at);
    char body[128];
    snprintf(body, sizeof(body), "{\"ticket\":\"%.32s\"}", at + 10);
    char origin[64];
    snprintf(origin, sizeof(origin), "http://127.0.0.1:%u", port);
    assert(ask_without_key(port, "POST", "/api/ticket", origin, "{\"ticket\":\"no\"}").status == 403);
    assert(ask_without_key(port, "POST", "/api/ticket", "https://example.com", body).status == 403);
    http_reply_t tailnet = ask(port, "POST", "/api/ticket", false, "100.64.0.9", NULL, body);
    assert(tailnet.status != 200 && !strstr(tailnet.body, host->local_key));
    http_reply_t got = ask_without_key(port, "POST", "/api/ticket", origin, body);
    assert(got.status == 200 && strstr(got.body, host->local_key));
    assert(ask_without_key(port, "POST", "/api/ticket", origin, body).status == 403);
    assert(ask_without_key(port, "GET", "/api/status", origin, "").status == 403);

    assert(ask(port, "POST", "/api/settings", true, NULL, NULL, "{\"launchAtLogin\":true}").status == 200 && g_autostart);
    assert(ask(port, "POST", "/api/settings", true, NULL, NULL, "{\"other\":true}").status == 400);
    assert(ask(port, "POST", "/api/settings", false, "100.64.0.9", NULL, "{\"launchAtLogin\":false}").status == 403);
}

int main(void) {
    alarm(20);
    char tmpl[] = "/tmp/tr-peers-auth-XXXXXX";
    char *dir = mkdtemp(tmpl);
    assert(dir != NULL);
    char settings_path[512];
    snprintf(settings_path, sizeof(settings_path), "%s/settings.json", dir);
    assert(setenv("REMOTEAPP_SETTINGS_PATH", settings_path, 1) == 0);

    tr_wol_cached_peer_t cached[2];
    memset(cached, 0, sizeof(cached));
    snprintf(cached[0].id, sizeof(cached[0].id), "peer-1");
    snprintf(cached[0].device_id, sizeof(cached[0].device_id), "0123456789abcdef0123456789abcdef");
    snprintf(cached[0].dns, sizeof(cached[0].dns), "studio.ts.net");
    snprintf(cached[0].name, sizeof(cached[0].name), "Studio");
    snprintf(cached[0].host_name, sizeof(cached[0].host_name), "Studio");
    snprintf(cached[0].device_type, sizeof(cached[0].device_type), "desktop");
    tr_lan_iface_t cached_lan[2];
    memset(cached_lan, 0, sizeof(cached_lan));
    cached[0].lans = &cached_lan[0];
    cached[0].lan_count = 1;
    snprintf(cached[0].lans[0].mac, sizeof(cached[0].lans[0].mac), "aa:bb:cc:dd:ee:ff");
    snprintf(cached[0].lans[0].broadcast, sizeof(cached[0].lans[0].broadcast), "192.168.1.255");
    snprintf(cached[0].lans[0].subnet, sizeof(cached[0].lans[0].subnet), "192.168.1.0/24");

    snprintf(cached[1].id, sizeof(cached[1].id), "peer-legacy");
    snprintf(cached[1].dns, sizeof(cached[1].dns), "legacy.ts.net");
    snprintf(cached[1].name, sizeof(cached[1].name), "Legacy");
    snprintf(cached[1].host_name, sizeof(cached[1].host_name), "Legacy");
    snprintf(cached[1].device_type, sizeof(cached[1].device_type), "desktop");
    cached[1].lans = &cached_lan[1];
    cached[1].lan_count = 1;
    snprintf(cached[1].lans[0].mac, sizeof(cached[1].lans[0].mac), "aa:bb:cc:dd:ee:11");
    snprintf(cached[1].lans[0].broadcast, sizeof(cached[1].lans[0].broadcast), "192.168.1.255");
    snprintf(cached[1].lans[0].subnet, sizeof(cached[1].lans[0].subnet), "192.168.1.0/24");
    assert(tr_wol_cache_merge_and_save(cached, 2));

    tr_host_t *host = (tr_host_t *)calloc(1, sizeof(*host));
    assert(host != NULL);
    pthread_mutex_init(&host->mu, NULL);
    pthread_mutex_init(&host->direct_ctrl_mu, NULL);
    pthread_mutex_init(&host->reaper_mu, NULL);
    pthread_cond_init(&host->reaper_cv, NULL);
    snprintf(host->hostname, sizeof(host->hostname), "Omarchy-Test");
    snprintf(host->local_key, sizeof(host->local_key),
             "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef");
    snprintf(host->direct_token, sizeof(host->direct_token), "A3K9M7");
    host->ts.running = true;
    host->tailnet_open = true;
    snprintf(host->ts.url, sizeof(host->ts.url), "https://linux.ts.net:7543");
    host->ts.peers = calloc(601, sizeof(*host->ts.peers));
    assert(host->ts.peers != NULL);
    host->ts.peer_count = 601;
    for (size_t i = 0; i < host->ts.peer_count; ++i) {
        host->ts.peers[i].online = true;
        host->ts.peers[i].mullvad_exit_node = true;
        snprintf(host->ts.peers[i].os, sizeof(host->ts.peers[i].os), "linux");
        snprintf(host->ts.peers[i].dns, sizeof(host->ts.peers[i].dns), "exit%zu.mullvad.ts.net", i);
    }
    snprintf(host->ts.peers[255].ipv4, sizeof(host->ts.peers[255].ipv4), "100.64.0.9");
    snprintf(host->ts.peers[255].cur_addr, sizeof(host->ts.peers[255].cur_addr), "192.0.2.9:41641");
    host->ts.peers[253].mullvad_exit_node = false;
    snprintf(host->ts.peers[253].id, sizeof(host->ts.peers[253].id), "peer-legacy");
    snprintf(host->ts.peers[253].hostname, sizeof(host->ts.peers[253].hostname), "Legacy");
    snprintf(host->ts.peers[253].dns, sizeof(host->ts.peers[253].dns), "legacy.ts.net");
    snprintf(host->ts.peers[253].os, sizeof(host->ts.peers[253].os), "linux");
    host->ts.peers[253].online = false;

    host->ts.peers[254].mullvad_exit_node = false;
    host->ts.peers[255].mullvad_exit_node = false;
    host->ts.peers[580].mullvad_exit_node = false;
    snprintf(host->ts.peers[580].os, sizeof(host->ts.peers[580].os), "ios");
    snprintf(host->ts.peers[254].id, sizeof(host->ts.peers[254].id), "peer-1");
    snprintf(host->ts.peers[254].hostname, sizeof(host->ts.peers[254].hostname), "Studio");
    snprintf(host->ts.peers[254].dns, sizeof(host->ts.peers[254].dns), "studio.ts.net");
    snprintf(host->ts.peers[254].os, sizeof(host->ts.peers[254].os), "macOS");
    host->ts.peers[254].online = false;

    int slow = socket(AF_INET, SOCK_STREAM, 0);
    assert(slow >= 0);
    int reuse = 1;
    setsockopt(slow, SOL_SOCKET, SO_REUSEADDR, &reuse, sizeof(reuse));
    struct sockaddr_in slow_addr = {.sin_family = AF_INET, .sin_port = htons(7543)};
    slow_addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    assert(bind(slow, (struct sockaddr *)&slow_addr, sizeof(slow_addr)) == 0);
    assert(listen(slow, 16) == 0);
    pthread_t slow_thread;
    assert(pthread_create(&slow_thread, NULL, slow_tls_peer, &slow) == 0);
    snprintf(host->ts.peers[255].id, sizeof(host->ts.peers[255].id), "slow-peer");
    snprintf(host->ts.peers[255].dns, sizeof(host->ts.peers[255].dns), "127.0.0.1");
    snprintf(host->ts.peers[255].os, sizeof(host->ts.peers[255].os), "linux");
    host->ts.peers[255].online = true;

    assert(tr_host_start_http(host) == 0);
    uint16_t main_port = tailhttp_port(host->http);
    assert(main_port > 0);

    host->direct_http = tr_host_start_direct_listener(host, 0);
    assert(host->direct_http != NULL);
    uint16_t direct_port = tailhttp_port(host->direct_http);
    assert(direct_port > 0);

    test_password_access(host, main_port);
    test_window_ticket(host, main_port);

    char req[1024];

    /* 1. Local panel request -> 200 */
    snprintf(req, sizeof(req),
             "GET /api/peers HTTP/1.1\r\n"
             "Host: 127.0.0.1:%u\r\n"
             "X-RemoteApp-Local: %s\r\n"
             "Connection: close\r\n\r\n",
             (unsigned)main_port, host->local_key);
    snprintf(host->ts.peers[254].last_seen, sizeof(host->ts.peers[254].last_seen), "first");
    peer_call_t first = {main_port, req, "first"};
    peer_call_t call = {main_port, req, "second"};
    pthread_t callers[8];
    double cold_start = precise_ms();
    assert(pthread_create(&callers[0], NULL, concurrent_peers, &first) == 0);
    while (atomic_load(&probe_count) == 0) usleep(1000);
    pthread_mutex_lock(&host->mu);
    snprintf(host->ts.peers[254].last_seen, sizeof(host->ts.peers[254].last_seen), "second");
    pthread_mutex_unlock(&host->mu);
    for (size_t i = 1; i < 8; ++i)
        assert(pthread_create(&callers[i], NULL, concurrent_peers, &call) == 0);
    for (size_t i = 0; i < 8; ++i) pthread_join(callers[i], NULL);
    double cold_ms = precise_ms() - cold_start;
    assert(cold_ms >= 250);
    assert(atomic_load(&probe_count) == 1);
    double warm_start = precise_ms();
    http_reply_t r = send_http(main_port, req);
    assert(r.status == 200);
    assert(r.discovery_complete == 1);
    assert_peer_row_json(r.body);

    double warm_ms = precise_ms() - warm_start;
    assert(warm_ms < 10);
    assert(atomic_load(&probe_count) == 1);
    char manual[1024];
    snprintf(manual, sizeof(manual), "GET /api/peers?paths=1 HTTP/1.1\r\n"
        "Host: 127.0.0.1:%u\r\nX-RemoteApp-Local: %s\r\nConnection: close\r\n\r\n",
        (unsigned)main_port, host->local_key);
    r = send_http(main_port, manual);
    assert(r.status == 200);
    assert(strstr(r.body, "\"networkPath\":") != NULL);
    assert(strstr(r.body, "\"os\":\"linux\"") != NULL);
    assert(strstr(r.body, "\"ip\":\"100.64.0.9\"") != NULL);
    assert(strstr(r.body, "\"online\":false") != NULL);
    assert(atomic_load(&probe_count) == 1);
    snprintf(manual, sizeof(manual), "GET /api/peers?refresh=1 HTTP/1.1\r\n"
        "Host: 127.0.0.1:%u\r\nX-RemoteApp-Local: %s\r\nConnection: close\r\n\r\n",
        (unsigned)main_port, host->local_key);
    warm_start = precise_ms();
    assert(send_http(main_port, manual).status == 200);
    assert(precise_ms() - warm_start < 10);
    for (size_t i = 0; i < 8; ++i) assert(send_http(main_port, manual).status == 200);
    usleep(400000);
    assert(atomic_load(&probe_count) == 2);
    usleep(5100000);
    warm_start = precise_ms();
    assert(send_http(main_port, req).status == 200);
    assert(precise_ms() - warm_start < 10);
    usleep(400000);
    assert(atomic_load(&probe_count) == 3);
    printf("peer cache: cold=%.3f ms warm=%.3f ms, 8 cold callers=1 sweep, manual/stale refresh=1 sweep each\n",
           cold_ms, warm_ms);

    /* 1b. /api/status and /api/device return matching persistent deviceId (and omit in --direct) */
    {
        char dev_req[512], st_req[512];
        snprintf(dev_req, sizeof(dev_req),
                 "GET /api/device HTTP/1.1\r\nHost: 127.0.0.1:%u\r\n"
                 "X-RemoteApp-Local: %s\r\nConnection: close\r\n\r\n",
                 (unsigned)main_port, host->local_key);
        snprintf(st_req, sizeof(st_req),
                 "GET /api/status HTTP/1.1\r\nHost: 127.0.0.1:%u\r\n"
                 "X-RemoteApp-Local: %s\r\nConnection: close\r\n\r\n",
                 (unsigned)main_port, host->local_key);
        http_reply_t dev_rep = send_http(main_port, dev_req);
        http_reply_t st_rep = send_http(main_port, st_req);
        assert(dev_rep.status == 200 && st_rep.status == 200);
        tr_jv_t *dev_jv = tr_json_parse(dev_rep.body, strlen(dev_rep.body));
        tr_jv_t *st_jv = tr_json_parse(st_rep.body, strlen(st_rep.body));
        const char *did_dev = tr_jv_str(tr_jv_get(dev_jv, "deviceId"), "");
        const char *did_st = tr_jv_str(tr_jv_get(st_jv, "deviceId"), "");
        assert(tr_settings_is_valid_device_id(did_dev));
        assert(strcmp(did_dev, did_st) == 0);
        tr_json_free(dev_jv);
        tr_json_free(st_jv);

        char ephem_settings[512];
        snprintf(ephem_settings, sizeof(ephem_settings), "%s/ephemeral-settings.json", dir);
        snprintf(dev_req, sizeof(dev_req),
                 "GET /api/device HTTP/1.1\r\nHost: 127.0.0.1:%u\r\n"
                 "Cookie: ra_auth=%s\r\nConnection: close\r\n\r\n",
                 (unsigned)main_port, host->direct_token);
        snprintf(st_req, sizeof(st_req),
                 "GET /api/status HTTP/1.1\r\nHost: 127.0.0.1:%u\r\n"
                 "Cookie: ra_auth=%s\r\nConnection: close\r\n\r\n",
                 (unsigned)main_port, host->direct_token);
        assert(setenv("REMOTEAPP_SETTINGS_PATH", ephem_settings, 1) == 0);
        host->cfg.direct_mode = true;
        dev_rep = send_http(main_port, dev_req);
        st_rep = send_http(main_port, st_req);
        host->cfg.direct_mode = false;
        assert(setenv("REMOTEAPP_SETTINGS_PATH", settings_path, 1) == 0);
        assert(dev_rep.status == 200 && st_rep.status == 200);
        dev_jv = tr_json_parse(dev_rep.body, strlen(dev_rep.body));
        st_jv = tr_json_parse(st_rep.body, strlen(st_rep.body));
        assert(tr_jv_get(dev_jv, "deviceId") == NULL);
        assert(tr_jv_get(st_jv, "deviceId") == NULL);
        assert(access(ephem_settings, F_OK) != 0);
        tr_json_free(dev_jv);
        tr_json_free(st_jv);
    }

    /* 2. Tailscale-authenticated remote request -> 200, but no other computer is named */
    snprintf(req, sizeof(req),
             "GET /api/peers HTTP/1.1\r\n"
             "Host: linux.ts.net:7543\r\n"
             "X-Forwarded-For: 100.64.0.99\r\n"
             "Connection: close\r\n\r\n");
    r = send_http(main_port, req);
    assert(r.status == 200);
    assert(strcmp(r.body, "[]") == 0);

    snprintf(req, sizeof(req), "POST /api/unlock HTTP/1.1\r\n"
             "Host: 127.0.0.1:%u\r\nOrigin: http://127.0.0.1:%u\r\n"
             "Content-Length: 2\r\nConnection: close\r\n\r\n{}",
             (unsigned)direct_port, (unsigned)direct_port);
    assert(send_http(direct_port, req).status == 401);
    snprintf(req, sizeof(req), "POST /api/unlock HTTP/1.1\r\n"
             "Host: 127.0.0.1:%u\r\nOrigin: https://other.example\r\n"
             "Cookie: ra_auth=%s\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}",
             (unsigned)direct_port, host->direct_token);
    assert(send_http(direct_port, req).status == 403);
    snprintf(req, sizeof(req), "POST /api/unlock HTTP/1.1\r\n"
             "Host: 127.0.0.1:%u\r\nOrigin: http://127.0.0.1:%u\r\n"
             "Cookie: ra_auth=%s\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}",
             (unsigned)direct_port, (unsigned)direct_port, host->direct_token);
    assert(send_http(direct_port, req).status == 200);

    /* 3. Direct Network authenticated remote request -> 403 */
    snprintf(req, sizeof(req),
             "GET /api/peers HTTP/1.1\r\n"
             "Host: 127.0.0.1:%u\r\n"
             "Cookie: ra_auth=%s\r\n"
             "Connection: close\r\n\r\n",
             (unsigned)direct_port, host->direct_token);
    r = send_http(direct_port, req);
    assert(r.status == 403);

    /* 4. Direct Network unauthenticated remote request -> 401 */
    snprintf(req, sizeof(req),
             "GET /api/peers HTTP/1.1\r\n"
             "Host: 127.0.0.1:%u\r\n"
             "Connection: close\r\n\r\n",
             (unsigned)direct_port);
    r = send_http(direct_port, req);
    assert(r.status == 401);

    /* 4b. Another host may ask whether its own question comes back, and nothing else */
    const char *questions[] = { "?chain=0123456789abcdef0123456789abcdef&hops=3", "" };
    for (int i = 0; i < 2; ++i) {
        snprintf(req, sizeof(req),
                 "GET /api/control-state%s HTTP/1.1\r\n"
                 "Host: 127.0.0.1:%u\r\n"
                 "Connection: close\r\n\r\n",
                 questions[i], (unsigned)direct_port);
        assert(send_http(direct_port, req).status == (i ? 401 : 200));
    }

    /* 5. Unauthenticated / untrusted remote requests on main listener -> 403 */
    snprintf(req, sizeof(req),
             "GET /api/peers HTTP/1.1\r\n"
             "Host: linux.ts.net:7543\r\n"
             "Connection: close\r\n\r\n");
    assert(send_http(main_port, req).status == 403);

    snprintf(req, sizeof(req),
             "GET /api/peers HTTP/1.1\r\n"
             "Host: other.ts.net:7543\r\n"
             "X-Forwarded-For: 100.64.0.99\r\n"
             "Connection: close\r\n\r\n");
    assert(send_http(main_port, req).status == 403);

    snprintf(req, sizeof(req),
             "GET /api/peers HTTP/1.1\r\n"
             "Host: linux.ts.net:7543\r\n"
             "X-Forwarded-For: 192.168.1.50\r\n"
             "Connection: close\r\n\r\n");
    assert(send_http(main_port, req).status == 403);

    snprintf(req, sizeof(req),
             "GET /api/peers HTTP/1.1\r\n"
             "Host: linux.ts.net:7543\r\n"
             "X-Forwarded-For: 100.64.0.99\r\n"
             "Tailscale-Funnel-Request: ?1\r\n"
             "Connection: close\r\n\r\n");
    assert(send_http(main_port, req).status == 403);

    g_trusted_proxy = false;
    snprintf(req, sizeof(req),
             "GET /api/peers HTTP/1.1\r\n"
             "Host: linux.ts.net:7543\r\n"
             "X-Forwarded-For: 100.64.0.99\r\n"
             "Connection: close\r\n\r\n");
    assert(send_http(main_port, req).status == 403);
    g_trusted_proxy = true;

    /* 6. Local-only admin route remains 403 for Tailscale remote viewer */
    snprintf(req, sizeof(req),
             "POST /api/direct HTTP/1.1\r\n"
             "Host: linux.ts.net:7543\r\n"
             "X-Forwarded-For: 100.64.0.99\r\n"
             "Origin: https://linux.ts.net:7543\r\n"
             "Content-Type: application/json\r\n"
             "Content-Length: 17\r\n"
             "Connection: close\r\n\r\n"
             "{\"enabled\":false}");
    assert(send_http(main_port, req).status == 403);

    /* 7. Normal mode secondary direct_http rejects local-key GET /api/status */
    snprintf(req, sizeof(req),
             "GET /api/status HTTP/1.1\r\n"
             "Host: 127.0.0.1:%u\r\n"
             "%s: %s\r\n"
             "Connection: close\r\n\r\n",
             (unsigned)direct_port, TR_LOCAL_KEY_HEADER, host->local_key);
    assert(send_http(direct_port, req).status == 401);
    snprintf(req, sizeof(req),
             "GET /api/status HTTP/1.1\r\n"
             "Host: 127.0.0.1:%u\r\n"
             "%s: %s\r\n"
             "Connection: close\r\n\r\n",
             (unsigned)main_port, TR_LOCAL_KEY_HEADER, host->local_key);
    assert(send_http(direct_port, req).status == 401);

    /* 8. Standalone Direct mode: local-key unlocks only GET /api/status */
    {
        tr_host_t *dh = (tr_host_t *)calloc(1, sizeof(*dh));
        assert(dh != NULL);
        pthread_mutex_init(&dh->mu, NULL);
        pthread_mutex_init(&dh->direct_ctrl_mu, NULL);
        pthread_mutex_init(&dh->reaper_mu, NULL);
        pthread_cond_init(&dh->reaper_cv, NULL);
        dh->cfg.direct_mode = true;
        snprintf(dh->hostname, sizeof(dh->hostname), "Direct-Test");
        snprintf(dh->local_key, sizeof(dh->local_key), "%s", host->local_key);
        snprintf(dh->direct_token, sizeof(dh->direct_token), "B4M8P2");
        dh->update.available = true;
        snprintf(dh->update.latest, sizeof(dh->update.latest), "9.9.9");
        assert(tr_host_start_http(dh) == 0);
        uint16_t dp = tailhttp_port(dh->http);

        snprintf(req, sizeof(req),
                 "GET /api/status HTTP/1.1\r\n"
                 "Host: 127.0.0.1:%u\r\n"
                 "%s: %s\r\n"
                 "Connection: close\r\n\r\n",
                 (unsigned)dp, TR_LOCAL_KEY_HEADER, dh->local_key);
        http_reply_t dr = send_http(dp, req);
        assert(dr.status == 200);
        tr_jv_t *st = tr_json_parse(dr.body, strlen(dr.body));
        assert(tr_jv_is_obj(st));
        assert(tr_jv_get(st, "deviceId") == NULL);
        assert(tr_jv_bool(tr_jv_get(st, "localSettings"), false));
        const tr_jv_t *upd = tr_jv_get(st, "update");
        assert(strcmp(tr_jv_str(tr_jv_get(upd, "state"), ""), "available") == 0);
        assert(strcmp(tr_jv_str(tr_jv_get(upd, "latest"), ""), "9.9.9") == 0);
        const tr_jv_t *dir_obj = tr_jv_get(st, "direct");
        assert(tr_jv_bool(tr_jv_get(dir_obj, "enabled"), false));
        assert((uint16_t)tr_jv_num(tr_jv_get(dir_obj, "port"), 0) == dp);
        assert(strcmp(tr_jv_str(tr_jv_get(dir_obj, "token"), ""), "B4M8P2") == 0);
        tr_json_free(st);

        /* Negative checks on GET /api/status without Direct cookie */
        snprintf(req, sizeof(req),
                 "GET /api/status HTTP/1.1\r\nHost: 127.0.0.1:%u\r\nConnection: close\r\n\r\n",
                 (unsigned)dp);
        assert(send_http(dp, req).status == 401);
        snprintf(req, sizeof(req),
                 "GET /api/status HTTP/1.1\r\nHost: 127.0.0.1:%u\r\n%s: %s\r\nConnection: close\r\n\r\n",
                 (unsigned)dp, TR_LOCAL_KEY_HEADER, "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff");
        assert(send_http(dp, req).status == 401);
        snprintf(req, sizeof(req),
                 "GET /api/status HTTP/1.1\r\nHost: evil.example:%u\r\n%s: %s\r\nConnection: close\r\n\r\n",
                 (unsigned)dp, TR_LOCAL_KEY_HEADER, dh->local_key);
        assert(send_http(dp, req).status == 401);
        snprintf(req, sizeof(req),
                 "GET /api/status HTTP/1.1\r\nHost: 127.0.0.1:%u\r\nHost: 127.0.0.1:%u\r\n%s: %s\r\nConnection: close\r\n\r\n",
                 (unsigned)dp, (unsigned)dp, TR_LOCAL_KEY_HEADER, dh->local_key);
        assert(send_http(dp, req).status == 400);
        const char *fwd_hdrs[] = {"X-Forwarded-For: 192.168.1.50", "Forwarded: for=192.168.1.50", "X-Real-IP: 192.168.1.50"};
        for (size_t i = 0; i < 3; ++i) {
            snprintf(req, sizeof(req),
                     "GET /api/status HTTP/1.1\r\nHost: 127.0.0.1:%u\r\n%s\r\n%s: %s\r\nConnection: close\r\n\r\n",
                     (unsigned)dp, fwd_hdrs[i], TR_LOCAL_KEY_HEADER, dh->local_key);
            assert(send_http(dp, req).status == 401);
        }

        /* Non-loopback peer rejected even with valid Host and local key */
        tailhttp_req_t syn;
        memset(&syn, 0, sizeof(syn));
        snprintf(syn.peer_ip, sizeof(syn.peer_ip), "192.168.1.50");
        char hval[64];
        snprintf(hval, sizeof(hval), "127.0.0.1:%u", (unsigned)dp);
        syn.headers[0].name = "Host";
        syn.headers[0].value = hval;
        syn.headers[1].name = (char *)TR_LOCAL_KEY_HEADER;
        syn.headers[1].value = dh->local_key;
        syn.header_count = 2;
        assert(!tr_host_is_local_request(dh, &syn, true));

        /* Other API routes remain 401 with local-key and no Direct cookie */
        const char *blocked[][2] = {
            {"GET", "/api/device"}, {"GET", "/api/peers"}, {"POST", "/api/offer"},
            {"POST", "/api/unlock"}, {"POST", "/api/update/install"}, {"POST", "/api/direct"},
            {"POST", "/api/wake"}
        };
        for (size_t i = 0; i < sizeof(blocked) / sizeof(blocked[0]); ++i) {
            snprintf(req, sizeof(req),
                     "%s %s HTTP/1.1\r\nHost: 127.0.0.1:%u\r\nOrigin: http://127.0.0.1:%u\r\n%s: %s\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}",
                     blocked[i][0], blocked[i][1], (unsigned)dp, (unsigned)dp, TR_LOCAL_KEY_HEADER, dh->local_key);
            assert(send_http(dp, req).status == 401);
        }

        /* Valid ra_auth cookie still returns 200 without localSettings/direct */
        snprintf(req, sizeof(req),
                 "GET /api/status HTTP/1.1\r\nHost: 127.0.0.1:%u\r\nCookie: ra_auth=%s\r\nConnection: close\r\n\r\n",
                 (unsigned)dp, dh->direct_token);
        dr = send_http(dp, req);
        assert(dr.status == 200);
        st = tr_json_parse(dr.body, strlen(dr.body));
        assert(tr_jv_is_obj(st));
        assert(!tr_jv_bool(tr_jv_get(st, "localSettings"), true));
        assert(tr_jv_get(st, "direct") == NULL);
        tr_json_free(st);

        tailhttp_stop(dh->http);
        tailhttp_destroy(dh->http);
        pthread_cond_destroy(&dh->reaper_cv);
        pthread_mutex_destroy(&dh->reaper_mu);
        pthread_mutex_destroy(&dh->direct_ctrl_mu);
        pthread_mutex_destroy(&dh->mu);
        free(dh);
    }

    tr_host_peers_stop(host);
    for (size_t i = 0; i < host->ts.peer_count; ++i) {
        if (i == 253 || i == 254) continue;
        tr_ts_peer_t *peer = &host->ts.peers[i];
        peer->mullvad_exit_node = false;
        snprintf(peer->os, sizeof(peer->os), "linux");
        snprintf(peer->dns, sizeof(peer->dns), "127.0.0.1");
    }
    double large_start = precise_ms();
    r = send_http(main_port, manual);
    double large_ms = precise_ms() - large_start;
    assert(r.status == 200);
    assert_peer_row_json(r.body);
    assert(r.discovery_complete == 0);
    assert(large_ms < 1000);
    peer_call_t pending = {main_port, manual, "second"};
    pthread_t pending_thread;
    assert(pthread_create(&pending_thread, NULL, concurrent_peers, &pending) == 0);
    usleep(20000);
    uint64_t stop_start = tr_host_now_ms();
    pthread_mutex_lock(&host->mu);
    host->stopping = true;
    pthread_mutex_unlock(&host->mu);
    tr_host_peers_cancel(host);
    tailhttp_stop(host->direct_http);
    tailhttp_destroy(host->direct_http);
    tailhttp_stop(host->http);
    tailhttp_destroy(host->http);
    tr_host_peers_stop(host);
    pthread_join(pending_thread, NULL);
    uint64_t stop_ms = tr_host_now_ms() - stop_start;
    assert(stop_ms < 250);
    printf("large sweep: first response=%.3f ms, in-flight request and probe shutdown=%llu ms\n",
           large_ms, (unsigned long long)stop_ms);
    pthread_cond_destroy(&host->reaper_cv);
    pthread_mutex_destroy(&host->reaper_mu);
    pthread_mutex_destroy(&host->direct_ctrl_mu);
    pthread_mutex_destroy(&host->mu);
    tr_ts_status_free(&host->ts);
    free(host);
    shutdown(slow, SHUT_RDWR);
    close(slow);
    pthread_join(slow_thread, NULL);

    char wol_path[512];
    snprintf(wol_path, sizeof(wol_path), "%s/wol-cache.json", dir);
    (void)unlink(wol_path);
    (void)unlink(settings_path);
    (void)rmdir(dir);
    unsetenv("REMOTEAPP_SETTINGS_PATH");

    printf("test_peers_auth: PASS\n");
    return 0;
}
