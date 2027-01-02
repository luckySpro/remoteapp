// Keeps computers from controlling each other in a circle, where one key press would repeat forever.
// linux/src/host/tr_host_loop.c explains how hosts ask each other.
#include "HostInternal.h"
#include "HttpClient.h"
#include <algorithm>
#include <cctype>
#include <cstddef>
#include <cstdlib>
#include <objbase.h>
#include <span>

namespace tv::host_detail {
namespace {
constexpr int kMaxHops = 4;
constexpr int kHopMs = 6000; // a hop may try three addresses; computers that are away end at the connect limit

bool validToken(const std::string& token) {
    return token.size() == 32 && token.find_first_not_of("0123456789abcdef") == std::string::npos;
}

std::string newToken() {
    GUID value{};
    if (FAILED(CoCreateGuid(&value))) return {};
    std::string out;
    for (const auto byte : std::as_bytes(std::span(&value, 1))) {
        for (const int shift : {4, 0}) out += "0123456789abcdef"[(std::to_integer<int>(byte) >> shift) & 15];
    }
    return out;
}

std::optional<bool> ask(const std::string& host, uint16_t port, bool secure, const std::string& token, int hops, bool end) {
    if (host.empty() || host.find_first_not_of("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.-:") != std::string::npos)
        return std::nullopt;
    const std::string name = host.find(':') == std::string::npos ? host : "[" + host + "]";
    const std::string path = "/api/control-state?chain=" + token + "&hops=" + std::to_string(hops);
    const std::string origin = std::string(secure ? "Origin: https://" : "Origin: http://") + name + ":" + std::to_string(port) + "\r\n";
    const std::wstring wideName(name.begin(), name.end()), widePath(path.begin(), path.end()), wideOrigin(origin.begin(), origin.end());
    http::RequestOptions opts;
    opts.method = end ? L"POST" : L"GET";
    opts.path = widePath.c_str();
    opts.headers = end ? wideOrigin.c_str() : nullptr;
    opts.secure = secure;
    opts.maxBytes = 1024;
    const auto resp = http::requestDirect(wideName.c_str(), port, opts, 1500, secure ? 4000 : 1000, 1000, kHopMs * (hops + 1));
    if (!resp.transportOk || resp.truncated || resp.status != 200) return std::nullopt;
    const auto doc = JsonDoc::parse(resp.body);
    return doc.isObject() && doc.root().boolean("viewing", false);
}

// Asks the host on the computer at `address`, over Tailscale when it is there, or on the port for passwords.
bool askComputer(HostState& state, const std::string& address, const std::string& token, int hops, bool end) {
    std::string dns;
    uint16_t ownPort = 0;
    {
        std::lock_guard lock(state.mutex);
        ownPort = state.directCfg.port;
        for (const auto& peer : state.net.peers) {
            if (std::find(peer.ips.begin(), peer.ips.end(), address) == peer.ips.end()) continue;
            std::string os = peer.os;
            for (char& c : os) c = static_cast<char>(std::tolower(static_cast<unsigned char>(c)));
            if (os == "ios" || os == "android" || os == "tvos") return false; // phones have no host to ask
            if (os == "macos" || os == "windows" || os == "linux") dns = peer.dns;
        }
    }
    if (!dns.empty()) {
        if (const auto viewing = ask(dns, 7543, true, token, hops, end)) return *viewing;
    }
    if (const auto viewing = ask(address, DirectConfig::kDefaultPort, false, token, hops, end)) return *viewing;
    if (!ownPort || ownPort == DirectConfig::kDefaultPort) return false;
    return ask(address, ownPort, false, token, hops, end).value_or(false);
}

// Ends the sessions of `owner`, or the one with `id`, after telling the viewer why.
void endSessions(HostState& state, const std::string& owner, const std::string& id, const std::string& message) {
    std::vector<std::shared_ptr<Session>> ended;
    {
        std::lock_guard lock(state.mutex);
        for (auto it = state.sessions.begin(); it != state.sessions.end();) {
            if (id.empty() ? it->second.owner == owner : it->first == id) {
                ended.push_back(std::move(it->second.session));
                it = state.sessions.erase(it);
            } else {
                ++it;
            }
        }
    }
    if (ended.empty()) return;
    for (const auto& session : ended) {
        session->sendMessage(message);
        session->close(false);
    }
    Sleep(40);
    for (const auto& session : ended) session->closeTransport();
}

// A viewer that only keeps its connection warm behind the list controls nothing.
std::vector<std::string> controllingLocked(const HostState& state) {
    std::vector<std::string> owners;
    for (const auto& [id, active] : state.sessions) {
        if (active.session && active.session->controlling() &&
            std::find(owners.begin(), owners.end(), active.owner) == owners.end()) owners.push_back(active.owner);
    }
    return owners;
}
} // namespace

bool closesCircle(HostState& state, const std::string& viewer, bool end) {
    if (state.test || viewer.empty()) return false;
    const std::string token = newToken();
    if (token.empty()) return false;
    {
        std::lock_guard lock(state.mutex);
        state.chainTokens.push_back(token);
    }
    const bool closes = askComputer(state, viewer, token, kMaxHops, end);
    std::lock_guard lock(state.mutex);
    state.chainTokens.erase(std::remove(state.chainTokens.begin(), state.chainTokens.end(), token), state.chainTokens.end());
    return closes;
}

void checkCircle(HostState& state, std::string sessionId, std::string owner) {
    if (state.test) return;
    {
        std::lock_guard lock(state.mutex);
        ++state.chainChecks;
    }
    std::thread([&state, sessionId = std::move(sessionId), owner = std::move(owner)] {
        if (closesCircle(state, owner, false)) endSessions(state, {}, sessionId, "reverse-control");
        std::lock_guard lock(state.mutex);
        --state.chainChecks;
        state.chainDone.notify_all();
    }).detach();
}

void waitCircleChecks(HostState& state) {
    std::unique_lock lock(state.mutex);
    state.chainDone.wait(lock, [&] { return state.chainChecks == 0; });
}

void handleControlState(HostState& state, const Req& r, Res& res, const std::string& caller) {
    const bool end = r.method == "POST";
    bool viewing = false;
    if (isChainQuestion(r)) {
        const std::string token = r.get_param_value("chain");
        if (!validToken(token)) return replyError(res, "Invalid chain", 400);
        const int hops = std::min(std::atoi(r.get_param_value("hops").c_str()), kMaxHops);
        bool mine = false;
        std::vector<std::string> owners;
        {
            std::lock_guard lock(state.mutex);
            mine = std::find(state.chainTokens.begin(), state.chainTokens.end(), token) != state.chainTokens.end();
            if (!mine && hops > 0) owners = controllingLocked(state);
        }
        // The first one asked is the viewer's computer. This one is that computer when it views itself.
        viewing = mine && hops < kMaxHops;
        for (const auto& owner : owners) {
            if (!askComputer(state, owner, token, hops - 1, false)) continue;
            viewing = true;
            if (!end) break;
            endSessions(state, owner, {}, "direction-switched");
        }
        if (end) viewing = false;
    } else if (end) { // versions before the chain ask only about themselves
        endSessions(state, caller, {}, "direction-switched");
    } else {
        std::lock_guard lock(state.mutex);
        const auto owners = controllingLocked(state);
        viewing = std::find(owners.begin(), owners.end(), caller) != owners.end();
    }
    auto doc = MutJsonDoc::object();
    doc.root().set("viewing", viewing);
    reply(res, doc);
}
} // namespace tv::host_detail
