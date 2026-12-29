#pragma once
// Finds a browser that can show a page without tabs, and brings back a remote window that is already open.
#include "BrowserSelect.h"
#include "WinFs.h"

#include <initializer_list>
#include <string>
#include <windows.h>
#include <knownfolders.h>
#include <shellapi.h>
#include <shlobj.h>
#include <shlwapi.h>

namespace panel_ui {
inline std::wstring toLowerCopy(std::wstring_view s) {
    std::wstring out(s);
    for (auto &ch : out)
        ch = towlower(ch);
    return out;
}

inline bool focusExistingPeerWindow(HWND self, const std::wstring &peerName) {
    if (peerName.empty())
        return false;
    struct FindCtx {
        HWND self;
        std::wstring needle;
        HWND found = nullptr;
    } ctx{self, toLowerCopy(peerName), nullptr};

    EnumWindows(
        [](HWND hwnd, LPARAM lp) -> BOOL {
            auto *c = reinterpret_cast<FindCtx *>(lp);
            if (hwnd == c->self || !IsWindowVisible(hwnd))
                return TRUE;
            int len = GetWindowTextLengthW(hwnd);
            if (len <= 0)
                return TRUE;
            std::wstring title(size_t(len) + 1, L'\0');
            int got = GetWindowTextW(hwnd, title.data(), len + 1);
            if (got <= 0)
                return TRUE;
            title.resize(size_t(got));
            auto lower = toLowerCopy(title);
            const std::wstring prefix = c->needle + L" \u00B7 ";
            const std::wstring tightPrefix = c->needle + L" \u00B7";
            if (lower.find(L"remoteapp") != std::wstring::npos &&
                (lower.rfind(prefix, 0) == 0 || lower.rfind(tightPrefix, 0) == 0)) {
                c->found = hwnd;
                return FALSE;
            }
            return TRUE;
        },
        reinterpret_cast<LPARAM>(&ctx));

    if (!ctx.found)
        return false;
    if (IsIconic(ctx.found))
        ShowWindow(ctx.found, SW_RESTORE);
    SetForegroundWindow(ctx.found);
    return true;
}
inline std::wstring findAppPathExe(const wchar_t *exeName) {
    std::wstring subkey = L"Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\";
    subkey += exeName;
    const HKEY kRoots[] = {HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};
    for (HKEY root : kRoots) {
        wchar_t buf[MAX_PATH]{};
        DWORD sz = sizeof(buf);
        if (RegGetValueW(root, subkey.c_str(), nullptr, RRF_RT_REG_SZ, nullptr, buf, &sz) == ERROR_SUCCESS &&
            buf[0] != L'\0') {
            std::wstring path = normalizeExePath(buf);
            if (!path.empty() && tv::fs::exists(path))
                return path;
        }
    }
    return {};
}

inline std::wstring findInKnownFolders(std::initializer_list<KNOWNFOLDERID> folders,
                                std::initializer_list<const wchar_t *> relPaths) {
    for (const wchar_t *rel : relPaths) {
        for (const auto &folderId : folders) {
            PWSTR folder = nullptr;
            if (SUCCEEDED(SHGetKnownFolderPath(folderId, 0, nullptr, &folder)) && folder) {
                auto candidate = tv::fs::join(folder, rel);
                CoTaskMemFree(folder);
                if (tv::fs::exists(candidate))
                    return candidate;
            }
        }
    }
    return {};
}

inline std::wstring findInstalledBrowser(BrowserFamily family) {
    switch (family) {
    case BrowserFamily::Chrome:
        if (auto p = findAppPathExe(L"chrome.exe"); !p.empty() && isRecognizedChromiumAppModeExe(p))
            return p;
        return findInKnownFolders(
            {FOLDERID_ProgramFiles, FOLDERID_ProgramFilesX86, FOLDERID_LocalAppData},
            {L"Google\\Chrome\\Application\\chrome.exe",
             L"Google\\Chrome Beta\\Application\\chrome.exe",
             L"Google\\Chrome Dev\\Application\\chrome.exe",
             L"Google\\Chrome SxS\\Application\\chrome.exe"});
    case BrowserFamily::Edge:
        if (auto p = findAppPathExe(L"msedge.exe"); !p.empty())
            return p;
        return findInKnownFolders(
            {FOLDERID_ProgramFilesX86, FOLDERID_ProgramFiles, FOLDERID_LocalAppData},
            {L"Microsoft\\Edge\\Application\\msedge.exe",
             L"Microsoft\\Edge Beta\\Application\\msedge.exe",
             L"Microsoft\\Edge Dev\\Application\\msedge.exe",
             L"Microsoft\\Edge SxS\\Application\\msedge.exe"});
    case BrowserFamily::Brave:
        if (auto p = findAppPathExe(L"brave.exe"); !p.empty())
            return p;
        return findInKnownFolders(
            {FOLDERID_ProgramFiles, FOLDERID_ProgramFilesX86, FOLDERID_LocalAppData},
            {L"BraveSoftware\\Brave-Browser\\Application\\brave.exe",
             L"BraveSoftware\\Brave-Browser-Beta\\Application\\brave.exe",
             L"BraveSoftware\\Brave-Browser-Nightly\\Application\\brave.exe"});
    case BrowserFamily::Chromium:
        if (auto p = findAppPathExe(L"chromium.exe"); !p.empty())
            return p;
        return findInKnownFolders(
            {FOLDERID_LocalAppData, FOLDERID_ProgramFiles, FOLDERID_ProgramFilesX86},
            {L"Chromium\\Application\\chrome.exe",
             L"Chromium\\Application\\chromium.exe"});
    case BrowserFamily::Helium:
        if (auto p = findAppPathExe(L"helium.exe"); !p.empty())
            return p;
        return findInKnownFolders(
            {FOLDERID_LocalAppData, FOLDERID_ProgramFiles, FOLDERID_ProgramFilesX86},
            {L"imput\\Helium\\Application\\helium.exe",
             L"imput\\Helium\\Application\\chrome.exe",
             L"Helium\\Application\\helium.exe",
             L"Helium\\Application\\chrome.exe"});
    case BrowserFamily::Vivaldi:
        if (auto p = findAppPathExe(L"vivaldi.exe"); !p.empty())
            return p;
        return findInKnownFolders(
            {FOLDERID_LocalAppData, FOLDERID_ProgramFiles, FOLDERID_ProgramFilesX86},
            {L"Vivaldi\\Application\\vivaldi.exe"});
    }
    return {};
}

inline std::wstring queryDefaultHttpsExe() {
    wchar_t browser[MAX_PATH]{};
    DWORD len = ARRAYSIZE(browser);
    if (SUCCEEDED(AssocQueryStringW(ASSOCF_IS_PROTOCOL, ASSOCSTR_EXECUTABLE, L"https", nullptr, browser, &len)) &&
        len > 0) {
        std::wstring clean = normalizeExePath(browser);
        if (!clean.empty() && tv::fs::exists(clean))
            return clean;
    }
    return {};
}

inline bool startProgram(const std::wstring &exe, const std::wstring &args) {
    std::wstring line = L"\"" + exe + L"\" " + args;
    STARTUPINFOW si{sizeof si};
    PROCESS_INFORMATION pi{};
    if (!CreateProcessW(exe.c_str(), line.data(), nullptr, nullptr, FALSE, 0, nullptr, nullptr, &si, &pi))
        return false;
    CloseHandle(pi.hThread);
    CloseHandle(pi.hProcess);
    return true;
}

// Only web addresses are opened. appMode asks for a window without tabs and address bar.
inline bool openUrl(const std::wstring &url, bool appMode) {
    if (url.rfind(L"https://", 0) != 0 && url.rfind(L"http://", 0) != 0)
        return false;
    if (url.find_first_of(L"\"\r\n") != std::wstring::npos)
        return false;
    if (appMode) {
        auto exe = resolveAppModeBrowser(queryDefaultHttpsExe(), findInstalledBrowser);
        if (!exe.empty() && startProgram(exe, L"--app=\"" + url + L"\""))
            return true;
    }
    return reinterpret_cast<INT_PTR>(ShellExecuteW(nullptr, L"open", url.c_str(), nullptr, nullptr, SW_SHOWNORMAL)) > 32;
}

} // namespace panel_ui
