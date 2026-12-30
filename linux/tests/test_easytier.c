#include "tr_easytier.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

#define CHECK(cond)                                                             \
    do {                                                                        \
        if (!(cond)) {                                                          \
            fprintf(stderr, "FAIL %s:%d: %s\n", __FILE__, __LINE__, #cond);     \
            return 1;                                                           \
        }                                                                       \
    } while (0)

static int write_script(const char *dir, const char *name, const char *body, char *out, size_t cap) {
    int n = snprintf(out, cap, "%s/%s", dir, name);
    if (n <= 0 || (size_t)n >= cap) return -1;
    FILE *f = fopen(out, "w");
    if (!f) return -1;
    if (fputs(body, f) == EOF) {
        fclose(f);
        return -1;
    }
    if (fclose(f) != 0) return -1;
    return chmod(out, 0700);
}

int main(void) {
    /* 1. Interface name classification */
    CHECK(tr_easytier_is_iface_name("easytier0"));
    CHECK(tr_easytier_is_iface_name("EasyTier"));
    CHECK(tr_easytier_is_iface_name("et_main"));
    CHECK(tr_easytier_is_iface_name("et-work"));
    CHECK(tr_easytier_is_iface_name("et0"));
    CHECK(!tr_easytier_is_iface_name("eth0"));
    CHECK(!tr_easytier_is_iface_name("enp0s3"));
    CHECK(!tr_easytier_is_iface_name("tailscale0"));
    CHECK(!tr_easytier_is_iface_name("docker0"));

    /* 2. Excluded container / virtual / loopback / proxy-TUN interfaces */
    CHECK(tr_direct_is_excluded_iface("docker0", "172.17.0.1"));
    CHECK(tr_direct_is_excluded_iface("br-1234567890ab", "172.18.0.1"));
    CHECK(!tr_direct_is_excluded_iface("br-lan", "192.168.1.1"));
    CHECK(tr_direct_is_excluded_iface("veth1234", "10.0.0.1"));
    CHECK(tr_direct_is_excluded_iface("virbr0", "192.168.122.1"));
    CHECK(tr_direct_is_excluded_iface("cni0", "10.88.0.1"));
    CHECK(tr_direct_is_excluded_iface("lo", "127.0.0.1"));
    CHECK(tr_direct_is_excluded_iface("eth0", "169.254.1.10"));
    CHECK(tr_direct_is_excluded_iface("utun0", "198.18.0.1"));
    CHECK(!tr_direct_is_excluded_iface("et_main", "10.144.144.11"));
    CHECK(!tr_direct_is_excluded_iface("enp1s0", "192.168.1.20"));
    CHECK(!tr_direct_is_excluded_iface("tailscale0", "100.64.0.10"));

    /* 3. JSON peer parsing (Local, p2p, relay, CIDR strip, numeric/string latency, dedup) */
    const char *sample =
        "["
        "  {\"ipv4\":\"10.144.144.11/24\",\"hostname\":\"node-a\",\"cost\":\"Local\",\"lat_ms\":\"-\",\"id\":\"100\"},"
        "  {\"ipv4\":\"10.144.144.12/24\",\"hostname\":\"node-b\",\"cost\":\"p2p\",\"lat_ms\":\"12.6\",\"id\":\"101\"},"
        "  {\"ipv4\":\"10.144.144.20\",\"hostname\":\"node-c\",\"cost\":\"relay(1)\",\"lat_ms\":28.2,\"id\":\"102\"},"
        "  {\"ipv4\":\"10.144.144.12\",\"hostname\":\"dup-node\",\"cost\":\"p2p\",\"lat_ms\":\"15.0\",\"id\":\"103\"},"
        "  {\"ipv4\":\"\",\"hostname\":\"relay-no-tun\",\"cost\":\"p2p\",\"lat_ms\":\"8.0\",\"id\":\"104\"}"
        "]";
    tr_et_status_t st = {0};
    CHECK(tr_easytier_parse_peers_json(sample, strlen(sample), &st));
    CHECK(st.running);
    CHECK(strcmp(st.ipv4, "10.144.144.11") == 0);
    CHECK(strcmp(st.hostname, "node-a") == 0);
    CHECK(st.peer_count == 2);
    CHECK(strcmp(st.peers[0].ipv4, "10.144.144.12") == 0);
    CHECK(strcmp(st.peers[0].hostname, "node-b") == 0);
    CHECK(strcmp(st.peers[0].network_path, "direct") == 0);
    CHECK(st.peers[0].latency_ms == 13);
    CHECK(strcmp(st.peers[1].ipv4, "10.144.144.20") == 0);
    CHECK(strcmp(st.peers[1].hostname, "node-c") == 0);
    CHECK(strcmp(st.peers[1].network_path, "relay") == 0);
    CHECK(st.peers[1].latency_ms == 28);

    tr_et_status_t snap = {0};
    CHECK(tr_et_status_copy(&snap, &st));
    tr_et_status_free(&st);
    CHECK(st.peers == NULL && st.peer_count == 0);
    CHECK(snap.peer_count == 2 && strcmp(snap.ipv4, "10.144.144.11") == 0);
    tr_et_status_free(&snap);

    /* 4. Invalid JSON fails cleanly */
    tr_et_status_t bad = {0};
    CHECK(!tr_easytier_parse_peers_json("not json", 8, &bad));
    CHECK(!bad.running);
    tr_et_status_free(&bad);

    /* 5. CLI subprocess execution with mock easytier-cli (including -p rpc arg) */
    char tmpdir[] = "/tmp/tr-easytier-test-XXXXXX";
    CHECK(mkdtemp(tmpdir) != NULL);
    char bin[512];
    CHECK(write_script(tmpdir, "mock_et.sh",
        "#!/bin/sh\n"
        "if [ \"$1\" = \"-p\" ] && [ \"$2\" = \"127.0.0.1:15999\" ] && [ \"$3\" = \"-o\" ] && [ \"$4\" = \"json\" ] && [ \"$5\" = \"peer\" ]; then\n"
        "  echo '[{\"ipv4\":\"10.144.0.1/24\",\"hostname\":\"host-a\",\"cost\":\"Local\",\"lat_ms\":\"-\"},{\"ipv4\":\"10.144.0.2/24\",\"hostname\":\"host-b\",\"cost\":\"p2p\",\"lat_ms\":\"4.2\"}]'\n"
        "  exit 0\n"
        "fi\n"
        "exit 1\n",
        bin, sizeof(bin)) == 0);

    tr_et_status_t cli_st = {0};
    CHECK(tr_easytier_query_with_bin(bin, "127.0.0.1:15999", &cli_st) == 0);
    CHECK(cli_st.installed && cli_st.running);
    CHECK(strcmp(cli_st.ipv4, "10.144.0.1") == 0);
    CHECK(cli_st.peer_count == 1);
    CHECK(strcmp(cli_st.peers[0].hostname, "host-b") == 0);
    CHECK(strcmp(cli_st.peers[0].ipv4, "10.144.0.2") == 0);
    CHECK(cli_st.peers[0].latency_ms == 4);
    tr_et_status_free(&cli_st);

    /* Non-matching args exit 1 -> returns -1 cleanly */
    CHECK(tr_easytier_query_with_bin(bin, NULL, &cli_st) != 0);
    CHECK(cli_st.installed && !cli_st.running);
    tr_et_status_free(&cli_st);

    unlink(bin);
    rmdir(tmpdir);
    printf("test_easytier passed\n");
    return 0;
}
