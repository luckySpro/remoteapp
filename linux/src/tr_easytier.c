#include "tr_easytier.h"
#include "tr_json.h"
#include "tr_proc.h"

#include <arpa/inet.h>
#include <ctype.h>
#include <ifaddrs.h>
#include <limits.h>
#include <math.h>
#include <net/if.h>
#include <netinet/in.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>

enum {
    TR_ET_CMD_TIMEOUT_MS = 2500,
};

static bool starts_with_ci(const char *s, const char *prefix) {
    if (!s || !prefix) return false;
    while (*prefix) {
        if (!*s || tolower((unsigned char)*s) != tolower((unsigned char)*prefix)) return false;
        ++s;
        ++prefix;
    }
    return true;
}

static bool contains_ci(const char *s, const char *needle) {
    if (!s || !needle || !needle[0]) return false;
    size_t nlen = strlen(needle);
    for (const char *p = s; *p; ++p) {
        size_t i = 0;
        while (i < nlen && p[i] && tolower((unsigned char)p[i]) == tolower((unsigned char)needle[i])) {
            ++i;
        }
        if (i == nlen) return true;
    }
    return false;
}

static bool check_trusted_parent_dirs(const char *path) {
    char raw_dir[PATH_MAX];
    snprintf(raw_dir, sizeof(raw_dir), "%s", path);
    char *slash = strrchr(raw_dir, '/');
    if (!slash) return false;
    if (slash == raw_dir) {
        raw_dir[1] = '\0';
    } else {
        *slash = '\0';
    }
    char dir[PATH_MAX];
    if (!realpath(raw_dir, dir)) return false;
    for (;;) {
        struct stat st;
        if (lstat(dir, &st) != 0 || !S_ISDIR(st.st_mode) || st.st_uid != 0 || (st.st_mode & 0022) != 0) {
            return false;
        }
        if (dir[0] == '/' && dir[1] == '\0') break;
        char *sep = strrchr(dir, '/');
        if (!sep) return false;
        if (sep == dir) {
            dir[1] = '\0';
        } else {
            *sep = '\0';
        }
    }
    return true;
}

static bool resolve_trusted_easytier_bin(char *out, size_t cap) {
    static const char *const kCandidates[] = {
        "/usr/local/bin/easytier-cli",
        "/usr/bin/easytier-cli",
        "/bin/easytier-cli",
        "/usr/sbin/easytier-cli",
        "/opt/easytier/easytier-cli", /* where the install script of EasyTier puts it */
    };
    if (!out || cap == 0) return false;
    for (size_t i = 0; i < sizeof(kCandidates) / sizeof(kCandidates[0]); ++i) {
        const char *cand = kCandidates[i];
        char resolved[PATH_MAX];
        if (!realpath(cand, resolved)) continue;
        struct stat st;
        if (lstat(resolved, &st) != 0 || !S_ISREG(st.st_mode)) continue;
        if (st.st_uid != 0 || (st.st_mode & 0022) != 0 || (st.st_mode & 0111) == 0) continue;
        if (access(resolved, X_OK) != 0) continue;
        if (!check_trusted_parent_dirs(cand) || !check_trusted_parent_dirs(resolved)) continue;
        int n = snprintf(out, cap, "%s", resolved);
        if (n > 0 && (size_t)n < cap) return true;
    }
    return false;
}

bool tr_easytier_is_installed(void) {
    char bin[PATH_MAX];
    return resolve_trusted_easytier_bin(bin, sizeof(bin));
}

bool tr_easytier_is_iface_name(const char *ifname) {
    if (!ifname || !ifname[0]) return false;
    if (contains_ci(ifname, "easytier")) return true;
    if (starts_with_ci(ifname, "et_") || starts_with_ci(ifname, "et-")) return true;
    if ((ifname[0] == 'e' || ifname[0] == 'E') &&
        (ifname[1] == 't' || ifname[1] == 'T') &&
        isdigit((unsigned char)ifname[2])) {
        return true;
    }
    return false;
}

static bool is_valid_ipv4(const char *ip, uint8_t octets[4]) {
    if (!ip || !ip[0]) return false;
    struct in_addr addr;
    if (inet_pton(AF_INET, ip, &addr) != 1) return false;
    if (octets) {
        uint32_t h = ntohl(addr.s_addr);
        octets[0] = (uint8_t)((h >> 24) & 0xFFu);
        octets[1] = (uint8_t)((h >> 16) & 0xFFu);
        octets[2] = (uint8_t)((h >> 8) & 0xFFu);
        octets[3] = (uint8_t)(h & 0xFFu);
    }
    return true;
}

/* Docker names a bridge "br-" and twelve hex digits. Others, like br-lan, are real networks. */
static bool is_docker_bridge(const char *ifname) {
    return strncmp(ifname, "br-", 3) == 0 && strlen(ifname) == 15 &&
           strspn(ifname + 3, "0123456789abcdef") == 12;
}

bool tr_direct_is_excluded_iface(const char *ifname, const char *ip) {
    if (ip && ip[0]) {
        uint8_t o[4] = {0};
        if (!is_valid_ipv4(ip, o)) return true;
        if (o[0] == 127) return true;                       /* loopback */
        if (o[0] == 169 && o[1] == 254) return true;        /* link-local */
        if (o[0] == 198 && (o[1] == 18 || o[1] == 19)) return true; /* RFC 2544 / proxy TUN */
    }
    if (!ifname || !ifname[0]) return false;
    if (strcmp(ifname, "lo") == 0) return true;
    if (starts_with_ci(ifname, "docker") ||
        is_docker_bridge(ifname) ||
        starts_with_ci(ifname, "veth") ||
        starts_with_ci(ifname, "virbr") ||
        starts_with_ci(ifname, "podman") ||
        starts_with_ci(ifname, "cni") ||
        starts_with_ci(ifname, "flannel") ||
        starts_with_ci(ifname, "kube-") ||
        starts_with_ci(ifname, "cali") ||
        starts_with_ci(ifname, "tunl")) {
        return true;
    }
    return false;
}

static bool strip_cidr_ipv4(const char *raw, char *out, size_t cap) {
    if (!raw || !raw[0] || !out || cap == 0) return false;
    while (*raw == ' ' || *raw == '\t') ++raw;
    const char *slash = strchr(raw, '/');
    size_t len = slash ? (size_t)(slash - raw) : strlen(raw);
    while (len > 0 && (raw[len - 1] == ' ' || raw[len - 1] == '\t')) --len;
    if (len == 0 || len >= cap) return false;
    memcpy(out, raw, len);
    out[len] = '\0';
    return is_valid_ipv4(out, NULL);
}

static int parse_latency_ms(const tr_jv_t *v) {
    if (!v) return -1;
    if (tr_jv_is_num(v)) {
        double d = tr_jv_num(v, -1.0);
        if (d < 0.0 || d > 60000.0) return -1;
        int ms = (int)lround(d);
        return ms < 1 ? 1 : ms;
    }
    const char *s = tr_jv_str(v, NULL);
    if (!s || !s[0] || strcmp(s, "-") == 0) return -1;
    char *end = NULL;
    double d = strtod(s, &end);
    if (end == s || d < 0.0 || d > 60000.0) return -1;
    int ms = (int)lround(d);
    return ms < 1 ? 1 : ms;
}

void tr_et_status_free(tr_et_status_t *status) {
    if (!status) return;
    free(status->peers);
    memset(status, 0, sizeof(*status));
}

bool tr_et_status_copy(tr_et_status_t *out, const tr_et_status_t *src) {
    if (!out || !src) return false;
    tr_et_peer_t *peers = NULL;
    if (src->peer_count > 0 && src->peers) {
        peers = calloc(src->peer_count, sizeof(*peers));
        if (!peers) return false;
        memcpy(peers, src->peers, src->peer_count * sizeof(*peers));
    }
    tr_et_status_t copy = *src;
    copy.peers = peers;
    tr_et_status_free(out);
    *out = copy;
    return true;
}

bool tr_easytier_parse_peers_json(const char *json, size_t len, tr_et_status_t *out) {
    if (!json || len == 0 || !out) return false;
    tr_jv_t *root = tr_json_parse(json, len);
    if (!tr_jv_is_arr(root)) {
        tr_json_free(root);
        return false;
    }

    size_t n = tr_jv_len(root);
    tr_et_peer_t *peers = NULL;
    if (n > 0) {
        size_t cap = n > TR_EASYTIER_MAX_PEERS ? TR_EASYTIER_MAX_PEERS : n;
        peers = calloc(cap, sizeof(*peers));
        if (!peers) {
            tr_json_free(root);
            return false;
        }
    }

    size_t count = 0;
    for (size_t i = 0; i < n; ++i) {
        const tr_jv_t *item = tr_jv_at(root, i);
        if (!tr_jv_is_obj(item)) continue;

        const char *raw_ip = tr_jv_str(tr_jv_get(item, "ipv4"), "");
        char ipv4[64] = {0};
        if (!strip_cidr_ipv4(raw_ip, ipv4, sizeof(ipv4))) continue;

        const char *hostname = tr_jv_str(tr_jv_get(item, "hostname"), "");
        const char *cost = tr_jv_str(tr_jv_get(item, "cost"), "");
        const char *id = tr_jv_str(tr_jv_get(item, "id"), "");
        int lat_ms = parse_latency_ms(tr_jv_get(item, "lat_ms"));
        bool is_local = (strcasecmp(cost, "local") == 0);

        if (is_local) {
            out->running = true;
            if (!out->ipv4[0]) snprintf(out->ipv4, sizeof(out->ipv4), "%s", ipv4);
            if (!out->hostname[0] && hostname[0]) {
                snprintf(out->hostname, sizeof(out->hostname), "%s", hostname);
            }
            continue;
        }

        if (count >= TR_EASYTIER_MAX_PEERS) continue;

        bool dup = false;
        for (size_t j = 0; j < count; ++j) {
            if (strcmp(peers[j].ipv4, ipv4) == 0) {
                dup = true;
                break;
            }
        }
        if (dup) continue;

        tr_et_peer_t *dst = &peers[count++];
        snprintf(dst->id, sizeof(dst->id), "%s", id[0] ? id : ipv4);
        snprintf(dst->hostname, sizeof(dst->hostname), "%s", hostname[0] ? hostname : ipv4);
        snprintf(dst->ipv4, sizeof(dst->ipv4), "%s", ipv4);
        snprintf(dst->cost, sizeof(dst->cost), "%s", cost);
        if (contains_ci(cost, "p2p")) {
            snprintf(dst->network_path, sizeof(dst->network_path), "direct");
        } else if (contains_ci(cost, "relay")) {
            snprintf(dst->network_path, sizeof(dst->network_path), "relay");
        }
        dst->latency_ms = lat_ms;
        dst->is_local = false;
    }

    tr_json_free(root);
    free(out->peers);
    out->peers = count > 0 ? peers : NULL;
    if (count == 0) free(peers);
    out->peer_count = count;
    if (count > 0) out->running = true;
    return true;
}

static bool is_safe_rpc_addr(const char *rpc) {
    if (!rpc || !rpc[0] || strlen(rpc) > 128) return false;
    for (const char *p = rpc; *p; ++p) {
        unsigned char c = (unsigned char)*p;
        if (!(isalnum(c) || c == '.' || c == ':' || c == '-' || c == '[' || c == ']')) return false;
    }
    return true;
}

int tr_easytier_query_with_bin(const char *et_bin, const char *rpc_portal, tr_et_status_t *out) {
    if (!out) return -1;
    tr_et_status_free(out);
    if (!et_bin || !et_bin[0]) return -1;
    out->installed = true;

    const char *argv_default[] = { et_bin, "-o", "json", "peer", NULL };
    const char *argv_rpc[] = { et_bin, "-p", rpc_portal, "-o", "json", "peer", NULL };
    const char *const *argv = (rpc_portal && is_safe_rpc_addr(rpc_portal)) ? argv_rpc : argv_default;

    char *raw = NULL;
    size_t raw_len = 0;
    int exit_code = -1;
    int rc = tr_proc_capture(argv, TR_ET_CMD_TIMEOUT_MS, 4 * 1024 * 1024,
                             false, &raw, &raw_len, &exit_code);
    if (rc != 0 || exit_code != 0 || !raw || raw_len == 0) {
        free(raw);
        return -1;
    }
    bool parsed = tr_easytier_parse_peers_json(raw, raw_len, out);
    free(raw);
    return (parsed && out->running) ? 0 : -1;
}

int tr_easytier_query(tr_et_status_t *out) {
    if (!out) return -1;
    tr_et_status_free(out);

    char et_bin[PATH_MAX];
    bool has_bin = resolve_trusted_easytier_bin(et_bin, sizeof(et_bin));
    const char *env_rpc = getenv("REMOTEAPP_EASYTIER_RPC");
    if (has_bin) {
        if (tr_easytier_query_with_bin(et_bin, (env_rpc && env_rpc[0]) ? env_rpc : NULL, out) == 0) {
            return 0;
        }
        out->installed = true;
    }

    /* Fall back to local EasyTier network interface detection when RPC portal is non-default or disabled. */
    tr_direct_iface_t ifaces[TR_DIRECT_MAX_INTERFACES];
    size_t n = tr_direct_list_interfaces(ifaces, TR_DIRECT_MAX_INTERFACES, NULL);
    for (size_t i = 0; i < n; ++i) {
        if (ifaces[i].is_easytier) {
            out->running = true;
            snprintf(out->ipv4, sizeof(out->ipv4), "%s", ifaces[i].address);
            return 0;
        }
    }
    return -1;
}

static uint64_t et_now_ms(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (uint64_t)ts.tv_sec * 1000ULL + (uint64_t)(ts.tv_nsec / 1000000L);
}

int tr_easytier_query_cached(tr_et_status_t *out, bool force) {
    static pthread_mutex_t mu = PTHREAD_MUTEX_INITIALIZER;
    static tr_et_status_t cached = {0};
    static uint64_t cached_ms = 0;
    static bool has_cache = false;

    if (!out) return -1;
    uint64_t now = et_now_ms();
    pthread_mutex_lock(&mu);
    if (!force && has_cache && (now - cached_ms) < 10000ULL) {
        bool ok = tr_et_status_copy(out, &cached);
        bool running = cached.running;
        pthread_mutex_unlock(&mu);
        return (ok && running) ? 0 : -1;
    }
    pthread_mutex_unlock(&mu);

    tr_et_status_t fresh = {0};
    int rc = tr_easytier_query(&fresh);

    pthread_mutex_lock(&mu);
    tr_et_status_copy(&cached, &fresh);
    cached_ms = et_now_ms();
    has_cache = true;
    pthread_mutex_unlock(&mu);

    *out = fresh;
    return rc;
}

typedef struct {
    tr_direct_iface_t iface;
    int rank;
} ranked_iface_t;

static int classify_linux_iface(const char *ifname, const char *ip, const char *et_self_ipv4,
                                tr_direct_iface_t *out) {
    uint8_t o[4] = {0};
    if (!is_valid_ipv4(ip, o)) return 99;

    snprintf(out->name, sizeof(out->name), "%s", ifname ? ifname : "");
    snprintf(out->address, sizeof(out->address), "%s", ip);
    out->is_easytier = false;

    bool is_et = tr_easytier_is_iface_name(ifname) ||
                 (et_self_ipv4 && et_self_ipv4[0] && strcmp(et_self_ipv4, ip) == 0);
    if (is_et) {
        out->is_easytier = true;
        snprintf(out->kind, sizeof(out->kind), "easytier");
        if (ifname && ifname[0]) {
            snprintf(out->label, sizeof(out->label), "EasyTier (%s) \xC2\xB7 %s", ifname, ip);
        } else {
            snprintf(out->label, sizeof(out->label), "EasyTier \xC2\xB7 %s", ip);
        }
        return 1;
    }

    bool looks_ts_or_vpn = (o[0] == 100 && o[1] >= 64 && o[1] <= 127) ||
                           starts_with_ci(ifname, "tailscale") ||
                           starts_with_ci(ifname, "wg") ||
                           starts_with_ci(ifname, "zt") ||
                           starts_with_ci(ifname, "tun") ||
                           starts_with_ci(ifname, "utun") ||
                           contains_ci(ifname, "vpn");
    if (looks_ts_or_vpn) {
        snprintf(out->kind, sizeof(out->kind), "vpn");
        if (starts_with_ci(ifname, "tailscale")) {
            snprintf(out->label, sizeof(out->label), "Tailscale \xC2\xB7 %s", ip);
        } else if (ifname && ifname[0]) {
            snprintf(out->label, sizeof(out->label), "VPN (%s) \xC2\xB7 %s", ifname, ip);
        } else {
            snprintf(out->label, sizeof(out->label), "VPN \xC2\xB7 %s", ip);
        }
        return 2;
    }

    bool physical_name = starts_with_ci(ifname, "eth") ||
                         starts_with_ci(ifname, "en") ||
                         starts_with_ci(ifname, "wl") ||
                         starts_with_ci(ifname, "em") ||
                         starts_with_ci(ifname, "bond");
    bool is_rfc1918 = (o[0] == 192 && o[1] == 168) ||
                      o[0] == 10 ||
                      (o[0] == 172 && o[1] >= 16 && o[1] <= 31);
    if (physical_name && is_rfc1918) {
        snprintf(out->kind, sizeof(out->kind), "lan");
        snprintf(out->label, sizeof(out->label), "LAN \xC2\xB7 %s", ip);
        return 0;
    }
    if (is_rfc1918) {
        snprintf(out->kind, sizeof(out->kind), "private");
        if (ifname && ifname[0]) {
            snprintf(out->label, sizeof(out->label), "%s \xC2\xB7 %s", ifname, ip);
        } else {
            snprintf(out->label, sizeof(out->label), "Private \xC2\xB7 %s", ip);
        }
        return 3;
    }
    snprintf(out->kind, sizeof(out->kind), "private");
    snprintf(out->label, sizeof(out->label), "%s \xC2\xB7 %s", (ifname && ifname[0]) ? ifname : "Network", ip);
    return 4;
}

static int cmp_ranked_iface(const void *va, const void *vb) {
    const ranked_iface_t *a = (const ranked_iface_t *)va;
    const ranked_iface_t *b = (const ranked_iface_t *)vb;
    if (a->rank != b->rank) return a->rank - b->rank;
    int nc = strcmp(a->iface.name, b->iface.name);
    if (nc != 0) return nc;
    return strcmp(a->iface.address, b->iface.address);
}

size_t tr_direct_list_interfaces(tr_direct_iface_t *out, size_t max_out, const char *et_self_ipv4) {
    if (!out || max_out == 0) return 0;
    struct ifaddrs *ifaddr = NULL;
    if (getifaddrs(&ifaddr) != 0 || !ifaddr) return 0;

    ranked_iface_t items[64];
    size_t count = 0;

    for (struct ifaddrs *ifa = ifaddr; ifa && count < 64; ifa = ifa->ifa_next) {
        if (!ifa->ifa_addr || ifa->ifa_addr->sa_family != AF_INET) continue;
        if ((ifa->ifa_flags & IFF_UP) == 0 || (ifa->ifa_flags & IFF_LOOPBACK) != 0) continue;
        struct sockaddr_in *sin = (struct sockaddr_in *)ifa->ifa_addr;
        char ip[64];
        if (!inet_ntop(AF_INET, &sin->sin_addr, ip, sizeof(ip))) continue;
        if (tr_direct_is_excluded_iface(ifa->ifa_name, ip)) continue;

        bool dup = false;
        for (size_t j = 0; j < count; ++j) {
            if (strcmp(items[j].iface.address, ip) == 0) {
                dup = true;
                break;
            }
        }
        if (dup) continue;

        memset(&items[count], 0, sizeof(items[count]));
        items[count].rank = classify_linux_iface(ifa->ifa_name, ip, et_self_ipv4, &items[count].iface);
        count++;
    }
    freeifaddrs(ifaddr);

    if (count > 1) {
        qsort(items, count, sizeof(items[0]), cmp_ranked_iface);
    }

    size_t written = count < max_out ? count : max_out;
    for (size_t i = 0; i < written; ++i) {
        out[i] = items[i].iface;
    }
    return written;
}
