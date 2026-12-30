#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define TR_EASYTIER_MAX_PEERS 64
#define TR_DIRECT_MAX_INTERFACES 16

typedef struct {
    char id[64];
    char hostname[128];
    char ipv4[64];
    char cost[32];
    char network_path[32];
    int latency_ms;
    bool is_local;
} tr_et_peer_t;

typedef struct {
    bool installed;
    bool running;
    char hostname[128];
    char ipv4[64];
    tr_et_peer_t *peers;
    size_t peer_count;
} tr_et_status_t;

typedef struct {
    char name[64];
    char address[64];
    char label[128];
    char kind[16]; /* "easytier", "lan", "vpn", "private" */
    bool is_easytier;
} tr_direct_iface_t;

void tr_et_status_free(tr_et_status_t *status);
bool tr_et_status_copy(tr_et_status_t *out, const tr_et_status_t *src);

bool tr_easytier_is_installed(void);
bool tr_easytier_is_iface_name(const char *ifname);
bool tr_direct_is_excluded_iface(const char *ifname, const char *ip);

/* Parse `easytier-cli -o json peer` output into *out. */
bool tr_easytier_parse_peers_json(const char *json, size_t len, tr_et_status_t *out);

/* Query EasyTier using an explicit binary path and optional RPC address (for testing). */
int tr_easytier_query_with_bin(const char *et_bin, const char *rpc_portal, tr_et_status_t *out);

/* Query EasyTier via trusted CLI path (or fall back to local EasyTier interface detection). */
int tr_easytier_query(tr_et_status_t *out);

/* Cached wrapper (10s TTL) to avoid spawning easytier-cli on frequent /api/status polls. */
int tr_easytier_query_cached(tr_et_status_t *out, bool force);

/* Enumerate active, non-container local IPv4 interfaces, ranked for Direct Network use. */
size_t tr_direct_list_interfaces(tr_direct_iface_t *out, size_t max_out, const char *et_self_ipv4);

#ifdef __cplusplus
}
#endif
