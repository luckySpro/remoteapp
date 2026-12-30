#pragma once
#include <cstdint>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

namespace tv {

struct EasyTierPeer {
    std::string id;
    std::string hostname;
    std::string ipv4;
    std::string cost;
    std::string networkPath;
    std::optional<int> latencyMs;
    bool isLocal = false;
};

struct EasyTierStatus {
    bool installed = false;
    bool running = false;
    std::string hostname;
    std::string ipv4;
    std::vector<EasyTierPeer> peers;
};

bool isEasyTierInterfaceName(std::string_view name);
bool parseEasyTierPeersJson(std::string_view json, EasyTierStatus& out);

EasyTierStatus queryEasyTier();
EasyTierStatus queryEasyTierCached(bool force = false);

} // namespace tv
