#include "EasyTier.h"
#include "DirectNetwork.h"
#include "Json.h"
#include "ProtectedFs.h"
#include "WinFs.h"
#include <windows.h>
#include <shlobj.h>
#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdlib>
#include <mutex>

namespace tv {
namespace {

struct Handle {
    HANDLE h = nullptr;
    ~Handle() { if (h && h != INVALID_HANDLE_VALUE) CloseHandle(h); }
};

std::string toLowerAscii(std::string_view s) {
    std::string out;
    out.reserve(s.size());
    for (unsigned char c : s) {
        out.push_back((c >= 'A' && c <= 'Z') ? static_cast<char>(c - 'A' + 'a') : static_cast<char>(c));
    }
    return out;
}

bool parseValidIPv4(std::string_view raw, std::string& out) {
    while (!raw.empty() && (raw.front() == ' ' || raw.front() == '\t')) raw.remove_prefix(1);
    const size_t slash = raw.find('/');
    if (slash != std::string_view::npos) raw = raw.substr(0, slash);
    while (!raw.empty() && (raw.back() == ' ' || raw.back() == '\t')) raw.remove_suffix(1);
    if (raw.empty() || raw.size() > 15) return false;

    int parts = 0;
    size_t i = 0;
    while (i < raw.size()) {
        if (parts >= 4) return false;
        size_t start = i;
        int val = 0;
        while (i < raw.size() && raw[i] >= '0' && raw[i] <= '9') {
            val = val * 10 + (raw[i] - '0');
            if (val > 255) return false;
            ++i;
        }
        if (i == start || (i - start > 1 && raw[start] == '0')) return false;
        ++parts;
        if (i < raw.size()) {
            if (raw[i] != '.') return false;
            ++i;
            if (i == raw.size()) return false;
        }
    }
    if (parts != 4) return false;
    out.assign(raw.data(), raw.size());
    return true;
}

std::optional<int> parseLatencyMs(JsonVal v) {
    double d = -1.0;
    if (v.isNum()) {
        d = v.num(-1.0);
    } else if (v.isString()) {
        const std::string s = v.str();
        if (s.empty() || s == "-") return std::nullopt;
        char* end = nullptr;
        d = std::strtod(s.c_str(), &end);
        if (end == s.c_str()) return std::nullopt;
    } else {
        return std::nullopt;
    }
    if (d < 0.0 || d > 60000.0) return std::nullopt;
    int ms = static_cast<int>(std::lround(d));
    return ms < 1 ? 1 : ms;
}

bool isSafeRpcAddr(const std::wstring& rpc) {
    if (rpc.empty() || rpc.size() > 128) return false;
    for (wchar_t c : rpc) {
        bool ok = (c >= L'a' && c <= L'z') || (c >= L'A' && c <= L'Z') ||
                  (c >= L'0' && c <= L'9') || c == L'.' || c == L':' ||
                  c == L'-' || c == L'[' || c == L']';
        if (!ok) return false;
    }
    return true;
}

// The host often runs as LocalSystem (Remote unlock). Never start a program there that another account of this
// computer could have placed: PATH, the current directory and C:\\easytier can all be written by ordinary users.
std::wstring resolveEasyTierCliExe() {
    constexpr const wchar_t* kName = L"easytier-cli.exe";
    auto inKnownFolder = [&](REFKNOWNFOLDERID folderId) -> std::wstring {
        PWSTR base = nullptr;
        std::wstring exe;
        if (SUCCEEDED(SHGetKnownFolderPath(folderId, 0, nullptr, &base)) && base)
            exe = fs::join(fs::join(base, L"EasyTier"), kName);
        if (base) CoTaskMemFree(base);
        return exe;
    };
    const std::wstring shared[] = {inKnownFolder(FOLDERID_ProgramFiles), L"C:\\EasyTier\\easytier-cli.exe"};
    for (const auto& exe : shared) {
        if (!exe.empty() && fs::isRegularFile(exe) && fs::isTrustedServiceExecutable(exe)) return exe;
    }
    if (fs::isCurrentProcessElevated()) return {};

    // As the signed-in user, that user's own folders are fine too.
    if (auto exe = inKnownFolder(FOLDERID_LocalAppData); !exe.empty() && fs::isRegularFile(exe)) return exe;
    std::wstring path(32768, L'\0');
    const DWORD size = GetEnvironmentVariableW(L"PATH", path.data(), DWORD(path.size()));
    if (!size || size >= path.size()) return {};
    path.resize(size);
    // With an explicit path the current directory is not searched.
    wchar_t found[MAX_PATH]{};
    const DWORD n = SearchPathW(path.c_str(), kName, nullptr, MAX_PATH, found, nullptr);
    if (n > 0 && n < MAX_PATH && fs::isAbsolute(found) && fs::isRegularFile(found)) return found;
    return {};
}

std::wstring readRpcEnv() {
    wchar_t buf[256]{};
    DWORD n = GetEnvironmentVariableW(L"REMOTEAPP_EASYTIER_RPC", buf, 256);
    if (n == 0 || n >= 256) return {};
    std::wstring val(buf, n);
    return isSafeRpcAddr(val) ? val : std::wstring{};
}

bool runEasyTierCli(const std::wstring& exe, const std::wstring& args, std::string& output) {
    output.clear();
    SECURITY_ATTRIBUTES sa{sizeof(sa), nullptr, TRUE};
    Handle reader, writer;
    if (!CreatePipe(&reader.h, &writer.h, &sa, 0)) return false;
    SetHandleInformation(reader.h, HANDLE_FLAG_INHERIT, 0);
    STARTUPINFOW si{sizeof(si)};
    si.dwFlags = STARTF_USESTDHANDLES;
    Handle discard{CreateFileW(L"NUL", GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE,
                               &sa, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr)};
    si.hStdError = discard.h;
    si.hStdOutput = writer.h;
    PROCESS_INFORMATION pi{};
    std::wstring cmd = L"\"" + exe + L"\" " + args;
    if (!CreateProcessW(exe.c_str(), cmd.data(), nullptr, nullptr, TRUE, CREATE_NO_WINDOW,
                        nullptr, nullptr, &si, &pi)) {
        return false;
    }
    Handle proc{pi.hProcess}, thread{pi.hThread};
    CloseHandle(writer.h);
    writer.h = nullptr;

    const ULONGLONG end = GetTickCount64() + 2500;
    for (;;) {
        DWORD available = 0, read = 0;
        if (!PeekNamedPipe(reader.h, nullptr, 0, nullptr, &available, nullptr)) break;
        if (available) {
            char buf[8192];
            if (!ReadFile(reader.h, buf, std::min<DWORD>(available, sizeof(buf)), &read, nullptr)) break;
            output.append(buf, read);
        } else if (WaitForSingleObject(proc.h, 20) == WAIT_OBJECT_0) {
            if (!PeekNamedPipe(reader.h, nullptr, 0, nullptr, &available, nullptr) || !available) break;
        }
        if (GetTickCount64() > end || output.size() > 4 * 1024 * 1024) {
            TerminateProcess(proc.h, 1);
            return false;
        }
    }
    WaitForSingleObject(proc.h, 500);
    DWORD status = 1;
    GetExitCodeProcess(proc.h, &status);
    return status == 0 && !output.empty();
}

} // namespace

bool isEasyTierInterfaceName(std::string_view name) {
    if (name.empty()) return false;
    const std::string low = toLowerAscii(name);
    if (low.find("easytier") != std::string::npos) return true;
    if (low.starts_with("et_") || low.starts_with("et-")) return true;
    if (low.size() >= 3 && low[0] == 'e' && low[1] == 't' &&
        low[2] >= '0' && low[2] <= '9') {
        return true;
    }
    return false;
}

bool parseEasyTierPeersJson(std::string_view json, EasyTierStatus& out) {
    auto doc = JsonDoc::parse(json);
    if (!doc.root().isArray()) return false;

    out.peers.clear();
    out.hostname.clear();
    out.ipv4.clear();

    constexpr size_t kMaxPeers = 64;
    doc.root().forEachArray([&](JsonVal item) {
        if (!item.isObject()) return;
        std::string ip;
        if (!parseValidIPv4(item.str("ipv4"), ip)) return;

        const std::string host = item.str("hostname");
        const std::string cost = item.str("cost");
        const std::string costLow = toLowerAscii(cost);
        const std::string id = item.str("id");
        auto lat = parseLatencyMs(item["lat_ms"]);

        if (costLow == "local") {
            out.running = true;
            if (out.ipv4.empty()) out.ipv4 = ip;
            if (out.hostname.empty() && !host.empty()) out.hostname = host;
            return;
        }

        if (out.peers.size() >= kMaxPeers) return;
        for (const auto& existing : out.peers) {
            if (existing.ipv4 == ip) return;
        }

        EasyTierPeer peer;
        peer.id = id.empty() ? ip : id;
        peer.hostname = host.empty() ? ip : host;
        peer.ipv4 = ip;
        peer.cost = cost;
        if (costLow.find("p2p") != std::string::npos) {
            peer.networkPath = "direct";
        } else if (costLow.find("relay") != std::string::npos) {
            peer.networkPath = "relay";
        }
        peer.latencyMs = lat;
        peer.isLocal = false;
        out.peers.push_back(std::move(peer));
    });

    if (!out.peers.empty()) out.running = true;
    return true;
}

EasyTierStatus queryEasyTier() {
    EasyTierStatus out;
    const std::wstring exe = resolveEasyTierCliExe();
    if (!exe.empty()) {
        out.installed = true;
        const std::wstring rpc = readRpcEnv();
        const std::wstring args = rpc.empty()
            ? L"-o json peer"
            : (L"-p " + rpc + L" -o json peer");
        std::string raw;
        if (runEasyTierCli(exe, args, raw) && parseEasyTierPeersJson(raw, out) && out.running) {
            return out;
        }
    }

    // Fall back to local EasyTier network interface detection when CLI/RPC is unavailable.
    auto ifaces = listDirectInterfaces();
    for (const auto& iface : ifaces) {
        if (iface.kind == "easytier" || isEasyTierInterfaceName(iface.name)) {
            out.running = true;
            if (out.ipv4.empty()) out.ipv4 = iface.address;
            break;
        }
    }
    return out;
}

EasyTierStatus queryEasyTierCached(bool force) {
    static std::mutex mu;
    static EasyTierStatus cached;
    static std::chrono::steady_clock::time_point cachedAt{};
    static bool hasCache = false;

    const auto now = std::chrono::steady_clock::now();
    {
        std::lock_guard lock(mu);
        if (!force && hasCache && (now - cachedAt) < std::chrono::seconds(10)) {
            return cached;
        }
    }

    EasyTierStatus fresh = queryEasyTier();
    {
        std::lock_guard lock(mu);
        cached = fresh;
        cachedAt = std::chrono::steady_clock::now();
        hasCache = true;
    }
    return fresh;
}

} // namespace tv
