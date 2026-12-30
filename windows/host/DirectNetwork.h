#pragma once
#include <cstdint>
#include "Json.h"
#include <string>
#include <string_view>
#include <vector>

namespace tv {

struct DirectConfig {
    static constexpr uint16_t kDefaultPort = 7544;
    bool enabled = false;
    uint16_t port = kDefaultPort;
    std::string token;       // what a signed-in browser keeps in its cookie; also in the QR link
    bool tailnetOpen = true; // Tailscale devices connect without a password
    bool chosen = false;     // the user has picked a password or password-free access
    std::string password;    // salted hash, empty when no password is set
};

struct DirectInterface {
    std::string name;
    std::string address;
    std::string label;
    std::string kind = {};
};

bool isValidDirectPort(int port);
std::string generateDirectToken(std::string* err = nullptr);
bool isShortDirectToken(std::string_view token);
std::string normalizeShortDirectCandidate(std::string_view candidate);
bool directTokenMatches(std::string_view candidate, std::string_view expected);
// Salted PBKDF2-SHA256 record, empty when the length is outside 8..128 bytes.
std::string makePasswordRecord(std::string_view password);
bool passwordMatches(std::string_view password, const std::string& record);
// New cookie secret: long once a password is set, otherwise the short code that people type.
std::string newDirectSecret(const DirectConfig& cfg, std::string* err = nullptr);
bool constantTimeEqual(std::string_view a, std::string_view b);

DirectConfig parseDirectConfig(JsonVal root, bool tailscaleInstalled);
DirectConfig loadDirectConfig();
bool saveDirectConfig(const DirectConfig& cfg, std::string* err = nullptr);

bool isExcludedDirectIPv4(std::string_view ip);
bool isLinkLocalDirectIPv4(std::string_view ip);
int directInterfaceRank(const DirectInterface& item, uint32_t ifType, bool isHardware, bool hasGateway);

std::vector<DirectInterface> listDirectInterfaces();
std::string resolveDirectHostIP(const std::string& hostHeader, const std::string& clientIP);
std::string resolveDirectHostIP(const std::string& hostHeader,
                                const std::string& clientIP,
                                const std::vector<DirectInterface>& active,
                                const std::vector<DirectInterface>& linkLocal);
std::string directBaseURL(const std::string& ip, uint16_t port);
std::string directShareURL(const std::string& ip, uint16_t port, const std::string& token);
std::string directQRURL(const std::string& ip, uint16_t port, const std::string& token);
struct EasyTierStatus;
void writeDirectStatus(MutJsonVal out, const DirectConfig& cfg, const std::string& error, bool includeToken);
void writeEasyTierStatus(MutJsonVal out, const EasyTierStatus& et, const DirectConfig& cfg, bool includeToken);
MutJsonDoc directStatusDoc(const DirectConfig& cfg, const std::string& error, bool includeToken);

} // namespace tv
