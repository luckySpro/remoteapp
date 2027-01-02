/*
 * Keeps computers from controlling each other in a circle, where one key press would repeat forever.
 *
 * A host that is about to be controlled asks the host on the viewer's computer whether its own question comes back:
 * every host passes the question on to the computers that control it. Only the host that asked knows its random
 * token, so nobody has to say who they are, and it works across networks.
 *
 *   GET  /api/control-state?chain=<token>&hops=<n>   {"viewing": true} when the circle closes
 *   POST the same                                    also ends the connection that closes it
 */
#include "tr_host_internal.h"
#include "util/tr_curl.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>

#define CHAIN_MAX_HOPS 4
#define CHAIN_HOP_MS   6000L /* a hop may try three addresses; computers that are away end at the connect limit */

static bool valid_token(const char *token) {
    size_t n = strlen(token);
    return n == TR_CHAIN_TOKEN_LEN && strspn(token, "0123456789abcdef") == n;
}

static bool is_desktop_peer_os(const char *os) {
    return strcasecmp(os, "macos") == 0 || strcasecmp(os, "windows") == 0 || strcasecmp(os, "linux") == 0;
}

/* Returns whether a host answered; `viewing` is its answer. */
static bool ask(const char *origin, const char *token, int hops, bool end, long connect_ms, bool *viewing) {
    const tr_curl_api_t *curl = tr_curl_get();
    void *easy = curl ? curl->easy_init() : NULL;
    if (!easy) return false;
    char url[448], body[512] = "", origin_hdr[352];
    snprintf(url, sizeof(url), "%s/api/control-state?chain=%s&hops=%d", origin, token, hops);
    snprintf(origin_hdr, sizeof(origin_hdr), "Origin: %s", origin);
    tr_curl_buf_t resp = { .buf = body, .cap = sizeof(body), .len = 0 };
    void *hdrs = NULL;
    (void)curl->easy_setopt(easy, TR_CURLOPT_URL, url);
    (void)curl->easy_setopt(easy, TR_CURLOPT_PROXY, "");
    (void)curl->easy_setopt(easy, TR_CURLOPT_NOSIGNAL, 1L);
    (void)curl->easy_setopt(easy, TR_CURLOPT_TIMEOUT_MS, CHAIN_HOP_MS * (hops + 1));
    (void)curl->easy_setopt(easy, TR_CURLOPT_CONNECTTIMEOUT_MS, connect_ms);
    (void)curl->easy_setopt(easy, TR_CURLOPT_WRITEFUNCTION, tr_curl_write_buf_cb);
    (void)curl->easy_setopt(easy, TR_CURLOPT_WRITEDATA, &resp);
    if (end) {
        hdrs = curl->slist_append(hdrs, origin_hdr);
        (void)curl->easy_setopt(easy, TR_CURLOPT_POST, 1L);
        (void)curl->easy_setopt(easy, TR_CURLOPT_POSTFIELDSIZE, 0L);
        (void)curl->easy_setopt(easy, TR_CURLOPT_HTTPHEADER, hdrs);
    }
    long code = 0;
    bool answered = curl->easy_perform(easy) == 0 &&
                    curl->easy_getinfo(easy, TR_CURLINFO_RESPONSE_CODE, &code) == 0 && code == 200;
    if (answered) {
        tr_jv_t *root = tr_json_parse(body, resp.len);
        *viewing = tr_jv_is_obj(root) && tr_jv_bool(tr_jv_get(root, "viewing"), false);
        tr_json_free(root);
    }
    if (hdrs) curl->slist_free_all(hdrs);
    curl->easy_cleanup(easy);
    return answered;
}

/* Asks the host on the computer at `address`, over Tailscale when it is there, or on the port for passwords. */
static bool ask_computer(tr_host_t *host, const char *address, const char *token, int hops, bool end) {
    char origin[320] = "";
    bool viewing = false, phone = false;
    pthread_mutex_lock(&host->mu);
    uint16_t own_port = host->cfg.direct_mode ? host->cfg.port : host->direct_port;
    for (size_t i = 0; host->ts.running && i < host->ts.peer_count; ++i) {
        const tr_ts_peer_t *p = &host->ts.peers[i];
        if (strcmp(p->ipv4, address) != 0 && strcmp(p->ipv6, address) != 0) continue;
        phone = strcasecmp(p->os, "iOS") == 0 || strcasecmp(p->os, "android") == 0 || strcasecmp(p->os, "tvOS") == 0;
        if (p->dns[0] && is_desktop_peer_os(p->os))
            snprintf(origin, sizeof(origin), "https://%s:%u", p->dns, (unsigned)host->cfg.https_port);
        break;
    }
    pthread_mutex_unlock(&host->mu);
    if (phone) return false; /* phones have no host to ask */
    if (origin[0] && ask(origin, token, hops, end, 4000L, &viewing)) return viewing;
    const uint16_t ports[2] = { TR_DIRECT_DEFAULT_PORT, own_port };
    const bool v6 = strchr(address, ':') != NULL;
    for (int i = 0; i < 2; ++i) {
        if (!ports[i] || (i && ports[i] == ports[0])) continue;
        snprintf(origin, sizeof(origin), v6 ? "http://[%s]:%u" : "http://%s:%u", address, (unsigned)ports[i]);
        if (ask(origin, token, hops, end, 1000L, &viewing)) return viewing;
    }
    return false;
}

bool tr_host_closes_circle(tr_host_t *host, const char *viewer, bool end) {
    char token[TR_CHAIN_TOKEN_LEN + 1];
    if (!viewer[0] || !tr_host_generate_random_hex(token, TR_CHAIN_TOKEN_LEN / 2)) return false;
    char *slot = NULL;
    pthread_mutex_lock(&host->mu);
    for (int i = 0; i < TR_CHAIN_TOKENS && !slot; ++i) {
        if (!host->chain_tokens[i][0]) slot = host->chain_tokens[i];
    }
    if (slot) memcpy(slot, token, sizeof(token));
    pthread_mutex_unlock(&host->mu);
    if (!slot) return false;
    bool closes = ask_computer(host, viewer, token, CHAIN_MAX_HOPS, end);
    pthread_mutex_lock(&host->mu);
    slot[0] = '\0';
    pthread_mutex_unlock(&host->mu);
    return closes;
}

/* Ends the sessions of `owner`, or of everyone in `id`, after telling the viewer why. */
static void end_sessions(tr_host_t *host, const char *owner, const char *id, const char *message) {
    tr_session_t *to_close[TR_MAX_SESSIONS];
    int count = 0;
    bool need_wake = false;
    pthread_mutex_lock(&host->mu);
    for (int i = 0; i < TR_MAX_SESSIONS; ++i) {
        tr_session_t *s = host->sessions[i];
        if (s && (owner ? strcmp(s->owner, owner) == 0 : strcmp(s->id, id) == 0)) {
            if (s->rtc) tailrtc_send_datachannel(s->rtc, message, strlen(message));
            tr_host_detach_session_locked(host, s);
            to_close[count++] = s;
        }
        pending_offer_t *po = &host->pending_offers_list[i];
        if (owner && po->active && strcmp(po->owner, owner) == 0) po->invalidated = true;
    }
    if (count > 0) {
        tr_host_refresh_idle_inhibit_locked(host);
        need_wake = tr_host_update_idle_state_locked(host);
    }
    pthread_mutex_unlock(&host->mu);
    if (count > 0) tr_host_sync_sleep_inhibit(host);
    for (int i = 0; i < count; ++i) tr_host_teardown_session_resources(to_close[i]);
    if (need_wake) tr_host_wake_reaper(host);
}

typedef struct {
    tr_host_t *host;
    char id[40];
    char owner[64];
} circle_check_t;

static void *check_circle(void *arg) {
    circle_check_t *check = arg;
    tr_host_t *host = check->host;
    if (tr_host_closes_circle(host, check->owner, false)) end_sessions(host, NULL, check->id, "reverse-control");
    pthread_mutex_lock(&host->mu);
    --host->chain_checks;
    pthread_cond_broadcast(&host->chain_cv);
    pthread_mutex_unlock(&host->mu);
    free(check);
    return NULL;
}

void tr_host_check_circle_locked(tr_host_t *host, const tr_session_t *s) {
    circle_check_t *check = host->stopping ? NULL : calloc(1, sizeof(*check));
    if (!check) return;
    check->host = host;
    memcpy(check->id, s->id, sizeof(check->id));
    memcpy(check->owner, s->owner, sizeof(check->owner));
    pthread_t thread;
    if (pthread_create(&thread, NULL, check_circle, check) != 0) {
        free(check);
        return;
    }
    pthread_detach(thread);
    ++host->chain_checks;
}

void tr_host_wait_circle_checks(tr_host_t *host) {
    pthread_mutex_lock(&host->mu);
    while (host->chain_checks > 0) pthread_cond_wait(&host->chain_cv, &host->mu);
    pthread_mutex_unlock(&host->mu);
}

static void add_owner(char owners[][64], size_t *count, const char *owner) {
    for (size_t i = 0; i < *count; ++i) {
        if (strcmp(owners[i], owner) == 0) return;
    }
    snprintf(owners[(*count)++], 64, "%s", owner);
}

/* A viewer that only keeps its connection warm behind the list controls nothing. One that is still connecting
 * counts, so that of two computers that start at the same time at least one is refused. */
static size_t controlling(tr_host_t *host, char owners[][64]) {
    size_t count = 0;
    for (int i = 0; i < TR_MAX_SESSIONS; ++i) {
        const tr_session_t *s = host->sessions[i];
        const pending_offer_t *po = &host->pending_offers_list[i];
        if (s && !atomic_load(&s->paused) && !atomic_load(&s->disconnected_ms)) add_owner(owners, &count, s->owner);
        if (po->active && !po->paused && !po->invalidated && !po->replaced) add_owner(owners, &count, po->owner);
    }
    return count;
}

void tr_host_handle_control_state(tr_host_t *host, tailhttp_conn_t *conn,
                                  const tailhttp_req_t *req, bool is_direct_req) {
    const bool end = strcmp(req->method, "POST") == 0;
    bool viewing = false;
    char token[80] = "", hops_text[8] = "";
    char owners[2 * TR_MAX_SESSIONS][64];
    if (tailhttp_query_param(req, "chain", token, sizeof(token))) {
        if (!valid_token(token)) {
            tailhttp_send_error(conn, 400, "Invalid chain", NULL, false);
            return;
        }
        (void)tailhttp_query_param(req, "hops", hops_text, sizeof(hops_text));
        int hops = atoi(hops_text);
        if (hops > CHAIN_MAX_HOPS) hops = CHAIN_MAX_HOPS;
        pthread_mutex_lock(&host->mu);
        bool mine = false;
        for (int i = 0; i < TR_CHAIN_TOKENS; ++i) mine |= strcmp(host->chain_tokens[i], token) == 0;
        size_t count = mine || hops <= 0 ? 0 : controlling(host, owners);
        pthread_mutex_unlock(&host->mu);
        /* The first one asked is the viewer's computer. This one is that computer when it views itself. */
        viewing = mine && hops < CHAIN_MAX_HOPS;
        for (size_t i = 0; i < count; ++i) {
            if (!ask_computer(host, owners[i], token, hops - 1, false)) continue;
            viewing = true;
            if (!end) break;
            end_sessions(host, owners[i], NULL, "direction-switched");
        }
        if (end) viewing = false;
    } else { /* versions before the chain ask only about themselves */
        char caller[64];
        tr_host_get_caller_ip(host, req, is_direct_req, caller, sizeof(caller));
        if (end) {
            end_sessions(host, caller, NULL, "direction-switched");
        } else {
            pthread_mutex_lock(&host->mu);
            size_t count = controlling(host, owners);
            pthread_mutex_unlock(&host->mu);
            for (size_t i = 0; i < count; ++i) viewing |= strcmp(owners[i], caller) == 0;
        }
    }
    tailhttp_send_json(conn, 200, viewing ? "{\"viewing\":true}" : "{\"viewing\":false}",
                       viewing ? 16 : 17, NULL);
}
