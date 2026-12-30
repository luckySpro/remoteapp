#include "Plugins.h"
#include "HttpClient.h"
#include "I18n.h"
#include "Json.h"
#include "WinFs.h"
#include "updater/Updater.h"
#include "updater/UpdaterInternal.h"

#include <mutex>
#include <string_view>
#include <thread>
#include <windows.h>
#include <shlobj.h>

namespace tv::plugins {
namespace {
constexpr wchar_t kCatalogUrl[] = L"https://github.com/luckySpro/remoteapp/releases/download/plugins/plugins.json";
constexpr std::string_view kPackagePrefix = "https://github.com/luckySpro/remoteapp/releases/download/";
constexpr char kPlatform[] = "windows-x64";
constexpr char kNotWritten[] = "The plugin folder cannot be written.";

const std::string &releaseKey() {
    static const std::string key = REMOTEAPP_UPDATE_KEY; // Development builds have none and read an unsigned list.
    return key;
}

struct State {
    std::mutex mu;
    std::string catalog, error; // the signed text
    ULONGLONG checked = 0;
    bool fetching = false, working = false;
    std::string job, stage, failed, reason;
    double progress = 0;
};
// Never destroyed: the worker threads are detached.
State &st() {
    static State &s = *new State;
    return s;
}

bool validId(const std::string &id) {
    return !id.empty() && id.size() <= 32 && id[0] != '-' &&
           id.find_first_not_of("abcdefghijklmnopqrstuvwxyz0123456789-") == std::string::npos;
}

std::wstring root() {
    wchar_t test[MAX_PATH]{};
    const DWORD n = GetEnvironmentVariableW(L"REMOTEAPP_PLUGINS_DIR", test, ARRAYSIZE(test));
    if (n > 0 && n < ARRAYSIZE(test)) return test;
    PWSTR folder = nullptr;
    std::wstring out;
    if (SUCCEEDED(SHGetKnownFolderPath(FOLDERID_LocalAppData, 0, nullptr, &folder)) && folder)
        out = fs::join(folder, L"RemoteApp\\Plugins");
    CoTaskMemFree(folder);
    return out;
}
std::wstring path(const std::string &id, const wchar_t *suffix = L"") {
    const auto base = root();
    return base.empty() ? base : fs::join(base, i18n::toWide(id) + suffix);
}

std::string readFile(const std::wstring &file) {
    HANDLE h = CreateFileW(file.c_str(), GENERIC_READ, FILE_SHARE_READ, nullptr, OPEN_EXISTING, 0, nullptr);
    if (h == INVALID_HANDLE_VALUE) return {};
    std::string out(65536, '\0');
    DWORD n = 0;
    if (!ReadFile(h, out.data(), DWORD(out.size()), &n, nullptr)) n = 0;
    CloseHandle(h);
    out.resize(n);
    return out;
}
bool writeFile(const std::wstring &file, const std::string &text) {
    HANDLE h = CreateFileW(file.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_ALWAYS, 0, nullptr);
    if (h == INVALID_HANDLE_VALUE) return false;
    DWORD n = 0;
    const bool ok = WriteFile(h, text.data(), DWORD(text.size()), &n, nullptr) && n == text.size();
    CloseHandle(h);
    return ok;
}

// A plugin that is just closing still holds its files. A folder in use cannot be renamed, so nothing is half removed.
bool setAside(const std::wstring &dir, const std::wstring &old) {
    fs::removeAll(old);
    for (int i = 0; fs::exists(dir); ++i) {
        if (MoveFileExW(dir.c_str(), old.c_str(), 0)) return true;
        if (i == 20) return false;
        Sleep(250);
    }
    return true;
}

void fetch() {
    auto &s = st();
    wchar_t other[512]{};
    const DWORD n = GetEnvironmentVariableW(L"REMOTEAPP_PLUGINS_URL", other, ARRAYSIZE(other));
    std::string body, ignored, error;
    if (!http::getString(n > 0 && n < ARRAYSIZE(other) ? other : kCatalogUrl, body, ignored)) {
        error = "offline";
        body.clear();
    } else {
        if (!releaseKey().empty()) body = updater::openSignedManifest(body, releaseKey());
        auto doc = JsonDoc::parse(body);
        if (!doc || !doc["plugins"].isArray()) {
            error = "The plugin list is not signed by RemoteApp.";
            body.clear();
        }
    }
    std::lock_guard lock(s.mu);
    if (!body.empty()) s.catalog = body;
    s.error = error;
    s.fetching = false;
}

// Called with the lock held.
void refreshLocked(bool force) {
    auto &s = st();
    const ULONGLONG now = GetTickCount64();
    if (s.fetching || (!force && s.checked && now - s.checked < (s.error.empty() ? 3600000ULL : 60000ULL))) return;
    s.checked = now;
    s.fetching = true;
    std::thread(fetch).detach();
}

// Quotes one argument the way CommandLineToArgvW reads it.
std::wstring quoted(const std::wstring &arg) {
    if (!arg.empty() && arg.find_first_of(L" \t\"") == std::wstring::npos) return arg;
    std::wstring out = L"\"";
    size_t slashes = 0;
    for (wchar_t c : arg) {
        if (c == L'\\') {
            ++slashes;
            continue;
        }
        out.append(c == L'"' ? slashes * 2 + 1 : slashes, L'\\');
        slashes = 0;
        out += c;
    }
    out.append(slashes * 2, L'\\');
    return out + L'"';
}

std::string start(const std::string &id) {
    constexpr char kFailed[] = "The plugin did not start.";
    const auto dir = path(id);
    auto doc = JsonDoc::parse(readFile(fs::join(dir, L"plugin.json")));
    std::wstring exe, line;
    doc["run"].forEachArray([&](JsonVal part) {
        const auto arg = i18n::toWide(part.str());
        if (exe.empty()) {
            if (!fs::isSafeRelative(arg)) return;
            exe = fs::join(dir, arg);
            line = quoted(exe);
        } else {
            line += L' ' + quoted(arg);
        }
    });
    if (exe.empty()) return kFailed;
    // Settings of another Node program must not reach the plugin.
    SetEnvironmentVariableW(L"NODE_OPTIONS", nullptr);
    SetEnvironmentVariableW(L"NODE_PATH", nullptr);
    STARTUPINFOW si{sizeof si};
    PROCESS_INFORMATION pi{};
    if (!CreateProcessW(exe.c_str(), line.data(), nullptr, nullptr, FALSE, CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP,
                        nullptr, dir.c_str(), &si, &pi)) return kFailed;
    CloseHandle(pi.hThread);
    DWORD code = 0;
    const bool failed = WaitForSingleObject(pi.hProcess, 400) == WAIT_OBJECT_0 && GetExitCodeProcess(pi.hProcess, &code) && code != 0;
    CloseHandle(pi.hProcess);
    if (failed) return kFailed;
    writeFile(path(id, L".on"), "");
    return {};
}

JsonVal findPlugin(const JsonDoc &doc, const std::string &id) {
    JsonVal found;
    doc["plugins"].forEachArray([&](JsonVal item) {
        if (!found && item.str("id") == id) found = item;
    });
    return found;
}

std::string install(const std::string &id, JsonVal entry) {
    const auto url = entry.str("url"), sha = entry.str("sha256");
    if ((!releaseKey().empty() && url.compare(0, kPackagePrefix.size(), kPackagePrefix) != 0) || !updater::detail::isValidSha256Hex(sha))
        return "The plugin has an unknown address.";
    const auto dir = path(id), fresh = path(id, L".new"), old = path(id, L".old"), file = path(id, L".part");
    if (dir.empty() || !fs::createDirectories(root())) return kNotWritten;
    std::string error, detail;
    if (!http::downloadFile(i18n::toWide(url), file, detail, L"RemoteApp-Updater/1.0", 512ULL * 1024 * 1024, 10000, 30000,
                            [](uint64_t done, uint64_t total) {
                                std::lock_guard lock(st().mu);
                                st().progress = total ? double(done) / double(total) : 0;
                            })) error = "The download was interrupted.";
    {
        std::lock_guard lock(st().mu);
        st().stage = "installing";
    }
    if (error.empty() && updater::computeFileSha256(file) != updater::detail::toLowerAscii(sha)) error = "The download is damaged.";
    if (error.empty() && !updater::detail::extractZipWithTar(file, fresh, detail, 300000)) error = "The package cannot be unpacked.";
    DeleteFileW(file.c_str());
    if (error.empty()) {
        auto info = MutJsonDoc::object();
        info.root().set("version", entry.str("version"));
        auto run = info.root().addArr("run");
        entry["run"].forEachArray([&](JsonVal part) { run.push(part.str()); });
        // The old version stays until the new one is complete.
        if (!writeFile(fs::join(fresh, L"plugin.json"), info.dump()) || !setAside(dir, old)) {
            error = kNotWritten;
        } else if (!MoveFileExW(fresh.c_str(), dir.c_str(), 0)) {
            MoveFileExW(old.c_str(), dir.c_str(), 0);
            error = kNotWritten;
        }
        fs::removeAll(old);
    }
    if (!error.empty()) {
        fs::removeAll(fresh);
        return error;
    }
    return start(id);
}

void installJob(const std::string &id) {
    auto &s = st();
    std::string text;
    {
        std::lock_guard lock(s.mu);
        text = s.catalog;
    }
    const auto doc = JsonDoc::parse(text);
    const auto entry = findPlugin(doc, id)["platforms"][kPlatform];
    const auto error = entry.isObject() ? install(id, entry) : "This plugin is not available for this computer.";
    std::lock_guard lock(s.mu);
    s.failed = error.empty() ? std::string() : id;
    s.reason = error;
    s.job.clear();
    s.working = false;
}

template <class Fn>
void eachInstalled(Fn &&visit) {
    const auto base = root();
    if (!fs::isDirectory(base)) return;
    fs::forEachDirEntry(base, [&](const fs::DirEntry &entry) {
        const auto id = i18n::toUtf8(fs::filename(entry.path));
        if (!entry.isDirectory() || !validId(id)) return true;
        const auto version = JsonDoc::parse(readFile(fs::join(entry.path, L"plugin.json"))).root().str("version");
        if (!version.empty()) visit(id, version);
        return true;
    });
}
} // namespace

std::string act(const std::string &action, const std::string &id) {
    auto &s = st();
    std::unique_lock lock(s.mu);
    if (action == "refresh") {
        refreshLocked(true);
        return {};
    }
    if (!validId(id)) return "Unknown plugin.";
    if (s.working) return "Another plugin is being installed.";
    s.failed.clear();
    if (action == "install") {
        s.working = true;
        s.job = id;
        s.stage = "downloading";
        s.progress = 0;
        std::thread(installJob, id).detach();
        return {};
    }
    lock.unlock();
    if (action == "start") return start(id);
    if (action != "stopped" && action != "remove") return "Unknown action.";
    DeleteFileW(path(id, L".on").c_str());
    if (action == "stopped") return {};
    const auto old = path(id, L".old");
    if (!setAside(path(id), old)) return "The plugin is still running.";
    fs::removeAll(old);
    return {};
}

void startEnabled() {
    eachInstalled([](const std::string &id, const std::string &) {
        if (fs::exists(path(id, L".on"))) start(id);
    });
}

std::string state() {
    auto doc = MutJsonDoc::object();
    auto out = doc.root();
    out.set("platform", kPlatform);
    auto installed = out.addObj("installed");
    eachInstalled([&](const std::string &id, const std::string &version) { installed.set(id.c_str(), version); });
    auto &s = st();
    std::lock_guard lock(s.mu);
    refreshLocked(false);
    out.set("loading", s.fetching);
    if (!s.error.empty()) out.set("error", s.error);
    if (!s.job.empty()) {
        auto job = out.addObj("job");
        job.set("id", s.job);
        job.set("state", s.stage);
        job.set("progress", s.progress);
    }
    if (!s.failed.empty()) {
        auto failed = out.addObj("failed");
        failed.set("id", s.failed);
        failed.set("error", s.reason);
    }
    // The list was parsed before it was kept, so it can go in as it is.
    return "{\"catalog\":" + (s.catalog.empty() ? std::string("null") : s.catalog) + "," + doc.dump().substr(1);
}

} // namespace tv::plugins
