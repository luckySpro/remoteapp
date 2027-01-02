#pragma once
#include "DirectNetwork.h"
#include "apps/InstalledApps.h"
#include "rtc/Session.h"
#include "Tailnet.h"
#include "transfer/Transfer.h"
#include "updater/Updater.h"
#include "TailHTTP.h"
#include "SmallContainers.h"
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <functional>
#include <mutex>
#include <optional>
#include <string>
#include <thread>
#include <vector>

namespace tv::host_detail {
using Req = http::Request;
using Res = http::Response;
struct Active { std::string owner, clientId; std::vector<std::string> hostIPs; bool direct = false; std::shared_ptr<Session> session; };
using SessionMap = tv::FlatMap<std::string, Active>;
struct AuthFailures {
    tv::FlatMap<std::string, std::vector<std::chrono::steady_clock::time_point>> byPeer;
    void clear() {
        byPeer.clear();
    }
};
struct HostState {
    bool test = false;
    bool physicalModes = false;
    int port = 0;
    std::string localHost;
    std::string localKey;
    std::wstring web;
    std::mutex mutex;
    std::mutex displayModeMutex;
    Tailnet net;
    PeerCache peerCache;
    DirectConfig directCfg;
    std::string directError;
    std::string lastSessionError;
    std::string lastSessionErrorCode;
    uint64_t lastSessionErrorAtMs = 0;
    std::string lastVddInstallError;
    AuthFailures authFailures;
    Rtc rtc;
    Transfer transfer;
    apps::Catalog catalog;
    updater::RemoteManager updaterMgr;
    SessionMap sessions;
    std::vector<std::string> chainTokens; // questions of this host that are under way, see ControlChain.cpp
    int chainChecks = 0;
    std::condition_variable chainDone;
    std::atomic<uint64_t> lastWindowRequest{0}; // an open RemoteApp page asks for the status all the time, and so does the tray, which is no browser
    bool restorePending = false;
    std::mutex privacyMutex; // before `mutex`
    std::string privacyOwner; // the viewer that turned the privacy screen on, or empty
    std::optional<std::chrono::steady_clock::time_point> idleSince;
    std::function<bool(const Req&)> local;
    std::function<bool(int, int)> tailscaleProxyVerifier;
    std::function<std::vector<Display>()> available;

    explicit HostState(std::wstring transferDir = {}) : transfer(std::move(transferDir)) {}
};
// The RemoteApp window on this computer, which an update closes and opens again.
struct OpenWindow {
    bool open = false;
    bool native = false;  // without WebView2 it is a page in a browser, which cannot be opened again
    bool unsaved = false; // something in it would be lost
    uint64_t idleMs = 0;  // since the last mouse or keyboard input on this computer
};
OpenWindow openWindow(const HostState& state);
// Whether Windows asks for an administrator before it installs an update.
bool automaticInstallAsks();
// With the window closed an update is not seen. An open window closes for a moment, so then nobody may be at the
// computer or control another one from it. A question from Windows would go unanswered, so it waits for a closed window.
constexpr bool mayInstallAutomatically(const OpenWindow& window, bool asks) {
    return !window.open || (window.native && !window.unsaved && !asks && window.idleMs >= 300000);
}
static_assert(mayInstallAutomatically({}, true));
static_assert(mayInstallAutomatically({true, true, false, 300000}, false));
static_assert(!mayInstallAutomatically({true, true, false, 299999}, false));
static_assert(!mayInstallAutomatically({true, true, true, 900000}, false));
static_assert(!mayInstallAutomatically({true, true, false, 900000}, true));
static_assert(!mayInstallAutomatically({true, false, false, 900000}, false));
struct PeerNetworkInfo {
    std::string peerId;
    std::string networkPath;
};
inline PeerNetworkInfo lookupPeerNetworkInfo(const std::vector<TailnetPeer>& peers, std::string_view owner) {
    PeerNetworkInfo out;
    for (const auto& peer : peers) {
        for (const auto& ip : peer.ips) {
            if (ip == owner) {
                out.peerId = peer.id;
                out.networkPath = peer.networkPathValue();
                return out;
            }
        }
    }
    return out;
}
// A viewer keeps its id when it connects again. Older ones have none.
inline const std::string& viewerOf(const std::string& sessionId, const Active& active) {
    return active.clientId.empty() ? sessionId : active.clientId;
}
inline void recordSessionDiagLocked(HostState& state, const SessionDiag& d) {
    if (!d.error.empty()) {
        state.lastSessionError = d.error;
        state.lastSessionErrorCode = d.errorCode;
        state.lastSessionErrorAtMs = GetTickCount64();
    } else if (d.connectedAtMs > state.lastSessionErrorAtMs) {
        state.lastSessionError.clear();
        state.lastSessionErrorCode.clear();
    }
}
void reply(Res& res, const MutJsonDoc& body, int status = 200);
void replyEmpty(Res& res, int status = 200);
void replyError(Res& res, std::string_view msg, int status = 400);
void writeUpdateStatus(MutJsonVal out, const updater::RemoteSnapshot& s);
JsonDoc parseBody(const std::string& text);
std::string peerIP(const Req& req);
std::string directPeerIP(const Req& req);
bool isDirectCookieValid(const Req& req, const std::string& token);
// Asked by other hosts, which have no password. It tells only whether their own question came back.
inline bool isChainQuestion(const Req& r) { return r.path == "/api/control-state" && r.has_param("chain"); }
// Whether the viewer's computer is controlled by this one, directly or through others. `end` also ends that.
bool closesCircle(HostState& state, const std::string& viewer, bool end);
// Checks a session that starts to show something in the background, and closes it when it closes a circle.
void checkCircle(HostState& state, std::string sessionId, std::string owner);
void waitCircleChecks(HostState& state);
void handleControlState(HostState& state, const Req& r, Res& res, const std::string& caller);
void registerTailnetAuth(http::Server& server, HostState& state);
void registerDirectAuth(http::Server& srv, HostState& state);
void expireAuthFailures(HostState& state);
void registerSessionRoutes(http::Server& srv, bool isDirect, HostState& state);
void registerCommonRoutes(http::Server& srv, bool isDirect, HostState& state);
void registerAppRoutes(http::Server& srv, HostState& state);
void registerPeersRoute(http::Server& server, HostState& state, std::function<void()> onLocalRequest = {});
} // namespace tv::host_detail
