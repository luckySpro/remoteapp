#include "EasyTier.h"
#include "DirectNetwork.h"
#include <cstdio>
#include <string>

using namespace tv;

#define CHECK(cond)                                                          \
    do {                                                                     \
        if (!(cond)) {                                                       \
            std::fprintf(stderr, "FAIL: %s (%s:%d)\n", #cond, __FILE__, __LINE__); \
            return 1;                                                        \
        }                                                                    \
    } while (0)

int main() {
    CHECK(isEasyTierInterfaceName("EasyTier"));
    CHECK(isEasyTierInterfaceName("easytier0"));
    CHECK(isEasyTierInterfaceName("et_main"));
    CHECK(isEasyTierInterfaceName("et-work"));
    CHECK(isEasyTierInterfaceName("et0"));
    CHECK(!isEasyTierInterfaceName("Ethernet"));
    CHECK(!isEasyTierInterfaceName("Tailscale"));

    const char* sample =
        "["
        "  {\"ipv4\":\"10.144.144.12/24\",\"hostname\":\"win-box\",\"cost\":\"Local\",\"lat_ms\":\"-\",\"id\":\"10\"},"
        "  {\"ipv4\":\"10.144.144.11/24\",\"hostname\":\"linux-box\",\"cost\":\"p2p\",\"lat_ms\":\"3.4\",\"id\":\"11\"},"
        "  {\"ipv4\":\"10.144.144.20\",\"hostname\":\"server-c\",\"cost\":\"relay(1)\",\"lat_ms\":22.7,\"id\":\"12\"},"
        "  {\"ipv4\":\"10.144.144.11\",\"hostname\":\"dup\",\"cost\":\"p2p\",\"lat_ms\":\"5.0\",\"id\":\"13\"},"
        "  {\"ipv4\":\"\",\"hostname\":\"relay-node\",\"cost\":\"p2p\",\"lat_ms\":\"1.0\",\"id\":\"14\"}"
        "]";

    EasyTierStatus st;
    CHECK(parseEasyTierPeersJson(sample, st));
    CHECK(st.running);
    CHECK(st.ipv4 == "10.144.144.12");
    CHECK(st.hostname == "win-box");
    CHECK(st.peers.size() == 2);
    CHECK(st.peers[0].ipv4 == "10.144.144.11");
    CHECK(st.peers[0].hostname == "linux-box");
    CHECK(st.peers[0].networkPath == "direct");
    CHECK(st.peers[0].latencyMs && *st.peers[0].latencyMs == 3);
    CHECK(st.peers[1].ipv4 == "10.144.144.20");
    CHECK(st.peers[1].hostname == "server-c");
    CHECK(st.peers[1].networkPath == "relay");
    CHECK(st.peers[1].latencyMs && *st.peers[1].latencyMs == 23);

    EasyTierStatus bad;
    CHECK(!parseEasyTierPeersJson("not-json", bad));
    CHECK(!bad.running);

    auto doc = MutJsonDoc::object();
    DirectConfig cfg;
    cfg.enabled = true;
    cfg.port = 7544;
    cfg.token = "ABC123";
    writeEasyTierStatus(doc.root(), st, cfg, true);
    auto parsed = JsonDoc::parse(doc.dump());
    CHECK(parsed.isObject());
    CHECK(parsed.root().boolean("running", false));
    CHECK(parsed.root().str("ipv4") == "10.144.144.12");
    CHECK(parsed.root().str("url") == "http://10.144.144.12:7544");
    CHECK(parsed.root().i64("peerCount", -1) == 2);

    std::printf("test_easytier passed\n");
    return 0;
}
