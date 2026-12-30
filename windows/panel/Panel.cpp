// The RemoteApp window: the shared page /host.html of the local host inside the system's WebView2.
// Without WebView2 the same page opens in a browser window without tabs.
#include "Browser.h"
#include "HttpClient.h"
#include "I18n.h"
#include "Json.h"
#include "Plugins.h"
#include "SettingsStore.h"
#include "Tailnet.h"
#include "VirtualDisplay.h"
#include "WinFs.h"

#include <algorithm>
#include <cmath>
#include <memory>
#include <string>
#include <string_view>
#include <thread>
#include <windows.h>
#include <dwmapi.h>
#include <shellapi.h>
#include <shlobj.h>
#include <wrl.h>
#include <WebView2.h>

using Microsoft::WRL::Callback;
using Microsoft::WRL::ComPtr;

namespace {
constexpr wchar_t kClass[] = L"RemoteApp.NativePanel"; // host/Main.cpp finds the window by this name
constexpr wchar_t kPortProp[] = L"RemoteApp.ApiPort";
constexpr wchar_t kUnsavedProp[] = L"RemoteApp.Unsaved"; // host/Host.cpp reads it before an automatic update
constexpr UINT msgCheckUpdates = WM_APP + 20;
constexpr UINT msgServiceDone = WM_APP + 21;
constexpr UINT msgDriverDone = WM_APP + 22;
constexpr UINT msgPlugins = WM_APP + 23;
constexpr UINT_PTR timerShow = 1, timerLoad = 2;
constexpr int kWidth = 540, kHeight = 720;

HWND window = nullptr;
ComPtr<ICoreWebView2Controller> controller;
ComPtr<ICoreWebView2> view;
HBRUSH background = nullptr;
int contentHeight = kHeight;
int showCommand = SW_SHOWNORMAL;
bool checkOnLoad = false, settingsOnLoad = false;
bool serviceBusy = false, driverBusy = false;
bool fellBack = false;
ULONGLONG lastLoad = 0;

uint16_t apiPort() {
    static const uint16_t port = [] {
        wchar_t buf[16]{};
        DWORD n = GetEnvironmentVariableW(L"REMOTEAPP_PANEL_PORT", buf, ARRAYSIZE(buf));
        unsigned long v = n > 0 && n < ARRAYSIZE(buf) ? wcstoul(buf, nullptr, 10) : 0;
        return static_cast<uint16_t>(v >= 1024 && v <= 65535 ? v : 17591);
    }();
    return port;
}
bool isolated() { return apiPort() != 17591; }
std::wstring origin() { return L"http://127.0.0.1:" + std::to_wstring(apiPort()); }
std::wstring text(tv::i18n::Key key) { return tv::i18n::tr(tv::resolvedLanguage(), key); }

std::wstring pageUrl(bool shell) {
    auto url = origin() + L"/host.html#k=" + tv::i18n::toWide(tv::settings::readLocalKey()) + L"&shell=win";
    if (shell) url += L"&can=unlock,vdd,plugins&pid=" + std::to_wstring(GetCurrentProcessId());
    if (checkOnLoad) url += L"&check=1";
    if (settingsOnLoad) url += L"&page=settings";
    return url;
}

void post(const wchar_t *path, std::string body) {
    std::thread([path, body = std::move(body)] {
        std::wstring headers = L"Origin: " + origin() + L"\r\nContent-Type: application/json\r\n" +
                               tv::settings::kLocalKeyHeaderW + L": " +
                               tv::i18n::toWide(tv::settings::readLocalKey()) + L"\r\n";
        tv::http::RequestOptions opts;
        opts.method = L"POST";
        opts.path = path;
        opts.headers = headers.c_str();
        opts.body = body;
        opts.maxBytes = 65536;
        tv::http::requestDirect(L"127.0.0.1", apiPort(), opts, 2000, 2000, 2000, 4000);
    }).detach();
}

void copyText(const std::wstring &value) {
    if (value.empty() || !OpenClipboard(window)) return;
    const size_t bytes = (value.size() + 1) * sizeof(wchar_t);
    if (HGLOBAL mem = GlobalAlloc(GMEM_MOVEABLE, bytes)) {
        void *p = GlobalLock(mem);
        if (p) {
            memcpy(p, value.c_str(), bytes);
            GlobalUnlock(mem);
        }
        if (!p || !EmptyClipboard() || !SetClipboardData(CF_UNICODETEXT, mem)) GlobalFree(mem);
    }
    CloseClipboard();
}

void load() {
    lastLoad = GetTickCount64();
    if (view) view->Navigate(pageUrl(true).c_str());
}

void reveal() {
    KillTimer(window, timerShow);
    if (IsWindowVisible(window)) return;
    LASTINPUTINFO input{sizeof input, 0};
    if (GetLastInputInfo(&input) && GetTickCount() - input.dwTime >= 240000) {
        // Nobody asked for the window: an automatic update opens it again, behind whatever is on the screen.
        SetWindowPos(window, HWND_BOTTOM, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW);
        if (controller) controller->put_IsVisible(TRUE);
        return;
    }
    ShowWindow(window, showCommand == SW_HIDE ? SW_SHOWNORMAL : showCommand);
    SetForegroundWindow(window);
    if (controller) {
        controller->put_IsVisible(TRUE);
        controller->MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC);
    }
}

// The page is as tall as its content, so the window follows it up to the height of the screen.
void fit() {
    const UINT dpi = GetDpiForWindow(window);
    MONITORINFO mi{sizeof mi};
    GetMonitorInfoW(MonitorFromWindow(window, MONITOR_DEFAULTTONEAREST), &mi);
    RECT now{}, want{0, 0, MulDiv(kWidth, dpi, 96), MulDiv(contentHeight, dpi, 96)};
    GetWindowRect(window, &now);
    AdjustWindowRectExForDpi(&want, GetWindowLongW(window, GWL_STYLE), FALSE, 0, dpi);
    const int w = want.right - want.left;
    const int h = (std::min)(int(want.bottom - want.top), int(mi.rcWork.bottom - mi.rcWork.top));
    const int y = (std::max)(int(mi.rcWork.top), (std::min)(int(now.top), int(mi.rcWork.bottom) - h));
    SetWindowPos(window, nullptr, now.left, y, w, h, SWP_NOZORDER | SWP_NOACTIVATE);
}

void paint(const std::string &hex, bool dark) {
    if (hex.size() != 7 || hex[0] != '#') return;
    const unsigned long rgb = strtoul(hex.c_str() + 1, nullptr, 16);
    const COLORREF color = RGB((rgb >> 16) & 255, (rgb >> 8) & 255, rgb & 255);
    const BOOL darkFrame = dark;
    // Windows 10 ignores the colour and keeps its own light or dark title bar.
    DwmSetWindowAttribute(window, 20, &darkFrame, sizeof darkFrame);
    DwmSetWindowAttribute(window, 35, &color, sizeof color);
    if (HBRUSH brush = CreateSolidBrush(color)) {
        if (background) DeleteObject(background);
        background = brush;
    }
    ComPtr<ICoreWebView2Controller2> two;
    if (controller && SUCCEEDED(controller.As(&two)))
        two->put_DefaultBackgroundColor({255, GetRValue(color), GetGValue(color), GetBValue(color)});
    InvalidateRect(window, nullptr, TRUE);
}

std::wstring hostExe() {
    wchar_t self[MAX_PATH]{};
    GetModuleFileNameW(nullptr, self, MAX_PATH);
    return tv::fs::join(tv::fs::parentPath(self), L"RemoteApp.exe");
}

void changeService(bool enable) {
    if (serviceBusy || isolated()) return;
    serviceBusy = true;
    std::thread([owner = window, enable] {
        const auto exe = hostExe();
        SHELLEXECUTEINFOW sei{sizeof sei};
        sei.fMask = SEE_MASK_NOCLOSEPROCESS;
        sei.hwnd = owner;
        sei.lpVerb = L"runas";
        sei.lpFile = exe.c_str();
        sei.lpParameters = enable ? L"--install-service" : L"--uninstall-service";
        sei.nShow = SW_HIDE;
        DWORD err = 0;
        if (!ShellExecuteExW(&sei)) {
            err = GetLastError();
        } else if (sei.hProcess) {
            WaitForSingleObject(sei.hProcess, 15000);
            DWORD code = 1;
            if (GetExitCodeProcess(sei.hProcess, &code) && code != 0) err = code;
            CloseHandle(sei.hProcess);
        }
        PostMessageW(owner, msgServiceDone, enable, LPARAM(err));
    }).detach();
}

void installDriver() {
    if (driverBusy || isolated()) return;
    driverBusy = true;
    std::thread([owner = window] {
        auto result = std::make_unique<tv::vdd::InstallResult>(tv::vdd::downloadAndInstallDriver(owner, 1920, 1080, true));
        if (PostMessageW(owner, msgDriverDone, 0, reinterpret_cast<LPARAM>(result.get()))) result.release();
    }).detach();
}

// Removing a plugin or starting it can take a moment, so the window does not wait for it.
void askPlugins(std::string action, std::string id) {
    std::thread([owner = window, action = std::move(action), id = std::move(id)] {
        const auto error = action.empty() ? std::string() : tv::plugins::act(action, id);
        auto reply = tv::MutJsonDoc::object();
        if (!error.empty()) reply.root().set("error", error);
        auto json = std::make_unique<std::wstring>(tv::i18n::toWide(
            "{\"plugins\":" + tv::plugins::state() + ",\"reply\":" + reply.dump() + "}"));
        if (PostMessageW(owner, msgPlugins, 0, reinterpret_cast<LPARAM>(json.get()))) json.release();
    }).detach();
}

void receive(const std::wstring &raw) {
    const int size = WideCharToMultiByte(CP_UTF8, 0, raw.data(), int(raw.size()), nullptr, 0, nullptr, nullptr);
    std::string json(size_t((std::max)(size, 0)), '\0');
    WideCharToMultiByte(CP_UTF8, 0, raw.data(), int(raw.size()), json.data(), size, nullptr, nullptr);
    auto doc = tv::JsonDoc::parse(json);
    if (!doc || !doc.root().isObject()) return;
    auto message = doc.root();
    auto value = message["value"];
    const auto action = message.str("action");
    if (action == "height") {
        const double height = message.num("value", 0);
        if (std::isfinite(height) && height > 0) {
            contentHeight = int((std::clamp)(height, 240.0, 2000.0));
            fit();
        }
    } else if (action == "skin") {
        if (value.isObject()) paint(value.str("color"), value.boolean("dark", false));
        // The first message comes after the page has drawn itself, so no blank window is seen.
        SetTimer(window, timerShow, 60, nullptr);
    } else if (action == "unsaved") {
        if (message.boolean("value", false)) SetPropW(window, kUnsavedProp, reinterpret_cast<HANDLE>(1));
        else RemovePropW(window, kUnsavedProp);
    } else if (action == "language") {
        auto body = tv::MutJsonDoc::object();
        body.root().set("language", message.str("value"));
        post(L"/api/settings", body.dump());
    } else if (action == "copy") {
        copyText(tv::i18n::toWide(message.str("value")));
    } else if (action == "open") {
        const auto url = tv::i18n::toWide(message.str("value"));
        // Plugins are pages of this computer. See web/plugins.js.
        if (url.rfind(L"https://", 0) == 0 || url.rfind(L"http://127.0.0.1:", 0) == 0) panel_ui::openUrl(url, false);
    } else if (action == "peer" && value.isObject()) {
        if (!panel_ui::focusExistingPeerWindow(window, tv::i18n::toWide(value.str("name"))) &&
            !panel_ui::openUrl(tv::i18n::toWide(value.str("url")), true))
            MessageBoxW(window, text(tv::i18n::Key::ErrOpenBrowser).c_str(), L"RemoteApp", MB_ICONWARNING);
    } else if (action == "unlock") {
        changeService(message.boolean("value", false));
    } else if (action == "vdd") {
        installDriver();
    } else if (action == "plugins") {
        askPlugins(value.str("action"), value.str("id"));
    } else if (action == "reload") {
        // The host restarted and has a new key.
        const ULONGLONG since = GetTickCount64() - lastLoad;
        SetTimer(window, timerLoad, since > 3000 ? 10 : UINT(3000 - since), nullptr);
    }
}

void fallBack() {
    if (fellBack) return;
    fellBack = true;
    panel_ui::openUrl(pageUrl(false), true);
    PostMessageW(window, WM_CLOSE, 0, 0);
}

HRESULT ready(HRESULT hr, ICoreWebView2Controller *created) {
    if (!window) return S_OK;
    if (FAILED(hr) || !created) {
        fallBack();
        return S_OK;
    }
    controller = created;
    controller->get_CoreWebView2(&view);
    if (!view) {
        fallBack();
        return S_OK;
    }
    ComPtr<ICoreWebView2Settings> settings;
    if (SUCCEEDED(view->get_Settings(&settings)) && settings) {
        settings->put_AreDevToolsEnabled(FALSE);
        settings->put_IsStatusBarEnabled(FALSE);
        settings->put_IsZoomControlEnabled(FALSE);
        settings->put_AreHostObjectsAllowed(FALSE);
        ComPtr<ICoreWebView2Settings3> three;
        if (SUCCEEDED(settings.As(&three))) three->put_AreBrowserAcceleratorKeysEnabled(FALSE);
        ComPtr<ICoreWebView2Settings4> four;
        if (SUCCEEDED(settings.As(&four))) {
            four->put_IsPasswordAutosaveEnabled(FALSE);
            four->put_IsGeneralAutofillEnabled(FALSE);
        }
    }
    EventRegistrationToken token{};
    // The window shows only the page of the local host. It carries the key, so nothing else may load here.
    view->add_NavigationStarting(Callback<ICoreWebView2NavigationStartingEventHandler>(
        [](ICoreWebView2 *, ICoreWebView2NavigationStartingEventArgs *args) -> HRESULT {
            LPWSTR uri = nullptr;
            if (SUCCEEDED(args->get_Uri(&uri)) && uri) {
                if (std::wstring_view(uri).rfind(origin() + L"/host.html", 0) != 0) args->put_Cancel(TRUE);
                CoTaskMemFree(uri);
            }
            return S_OK;
        }).Get(), &token);
    view->add_NewWindowRequested(Callback<ICoreWebView2NewWindowRequestedEventHandler>(
        [](ICoreWebView2 *, ICoreWebView2NewWindowRequestedEventArgs *args) -> HRESULT {
            args->put_Handled(TRUE);
            return S_OK;
        }).Get(), &token);
    view->add_NavigationCompleted(Callback<ICoreWebView2NavigationCompletedEventHandler>(
        [](ICoreWebView2 *, ICoreWebView2NavigationCompletedEventArgs *args) -> HRESULT {
            BOOL ok = FALSE;
            args->get_IsSuccess(&ok);
            // The host may still be starting.
            if (!ok) SetTimer(window, timerLoad, 700, nullptr);
            else checkOnLoad = settingsOnLoad = false;
            return S_OK;
        }).Get(), &token);
    view->add_WebMessageReceived(Callback<ICoreWebView2WebMessageReceivedEventHandler>(
        [](ICoreWebView2 *, ICoreWebView2WebMessageReceivedEventArgs *args) -> HRESULT {
            LPWSTR json = nullptr;
            if (SUCCEEDED(args->get_WebMessageAsJson(&json)) && json) {
                const std::wstring copy(json);
                CoTaskMemFree(json);
                receive(copy);
            }
            return S_OK;
        }).Get(), &token);
    view->add_ProcessFailed(Callback<ICoreWebView2ProcessFailedEventHandler>(
        [](ICoreWebView2 *, ICoreWebView2ProcessFailedEventArgs *) -> HRESULT {
            SetTimer(window, timerLoad, 1000, nullptr);
            return S_OK;
        }).Get(), &token);
    RECT area{};
    GetClientRect(window, &area);
    controller->put_Bounds(area);
    load();
    SetTimer(window, timerShow, 4000, nullptr);
    return S_OK;
}

std::wstring dataFolder() {
    PWSTR folder = nullptr;
    std::wstring out;
    if (SUCCEEDED(SHGetKnownFolderPath(FOLDERID_LocalAppData, 0, nullptr, &folder)) && folder)
        out = tv::fs::join(folder, L"RemoteApp\\Window" + (isolated() ? std::to_wstring(apiPort()) : std::wstring()));
    CoTaskMemFree(folder);
    return out;
}

void startView() {
    const auto folder = dataFolder();
    const HRESULT hr = CreateCoreWebView2EnvironmentWithOptions(
        nullptr, folder.empty() ? nullptr : folder.c_str(), nullptr,
        Callback<ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler>(
            [](HRESULT result, ICoreWebView2Environment *environment) -> HRESULT {
                if (!window) return S_OK;
                if (FAILED(result) || !environment ||
                    FAILED(environment->CreateCoreWebView2Controller(
                        window, Callback<ICoreWebView2CreateCoreWebView2ControllerCompletedHandler>(ready).Get())))
                    fallBack();
                return S_OK;
            }).Get());
    if (FAILED(hr)) fallBack();
}

LRESULT CALLBACK proc(HWND w, UINT msg, WPARAM a, LPARAM b) {
    switch (msg) {
    case WM_SIZE:
        if (controller) {
            RECT area{};
            GetClientRect(w, &area);
            controller->put_IsVisible(a != SIZE_MINIMIZED);
            if (a != SIZE_MINIMIZED) controller->put_Bounds(area);
        }
        return 0;
    case WM_MOVE:
        if (controller) controller->NotifyParentWindowPositionChanged();
        break;
    case WM_SETFOCUS:
        if (controller) controller->MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC);
        return 0;
    case WM_DPICHANGED: {
        const auto *r = reinterpret_cast<const RECT *>(b);
        SetWindowPos(w, nullptr, r->left, r->top, r->right - r->left, r->bottom - r->top, SWP_NOZORDER | SWP_NOACTIVATE);
        fit();
        return 0;
    }
    case WM_ERASEBKGND: {
        RECT area{};
        GetClientRect(w, &area);
        FillRect(HDC(a), &area, background ? background : GetSysColorBrush(COLOR_WINDOW));
        return 1;
    }
    case WM_TIMER:
        KillTimer(w, a);
        if (a == timerShow) reveal();
        if (a == timerLoad) load();
        return 0;
    case msgCheckUpdates:
        checkOnLoad = true;
        load();
        return 0;
    case msgServiceDone: {
        serviceBusy = false;
        const DWORD err = DWORD(b);
        if (err == 0) {
            panel_ui::startProgram(hostExe(), L"--tray");
        } else if (err != ERROR_CANCELLED) {
            MessageBoxW(w, text(a ? tv::i18n::Key::ErrEnableRemoteUnlock : tv::i18n::Key::ErrDisableRemoteUnlock).c_str(),
                        L"RemoteApp", MB_ICONWARNING);
        }
        return 0;
    }
    case msgPlugins: {
        std::unique_ptr<std::wstring> json(reinterpret_cast<std::wstring *>(b));
        if (json && view) view->PostWebMessageAsJson(json->c_str());
        return 0;
    }
    case msgDriverDone: {
        driverBusy = false;
        std::unique_ptr<tv::vdd::InstallResult> result(reinterpret_cast<tv::vdd::InstallResult *>(b));
        if (result && !result->ok && !result->cancelled)
            MessageBoxW(w, tv::i18n::toWide(result->error.empty() ? "Could not install the driver." : result->error).c_str(),
                        L"RemoteApp", MB_ICONWARNING);
        return 0;
    }
    case WM_DESTROY:
        RemovePropW(w, kPortProp);
        RemovePropW(w, kUnsavedProp);
        if (controller) controller->Close();
        view.Reset();
        controller.Reset();
        window = nullptr;
        PostQuitMessage(0);
        return 0;
    }
    return DefWindowProcW(w, msg, a, b);
}
} // namespace

namespace tv {
int runPanel(HINSTANCE instance, std::wstring_view args, int show) {
    checkOnLoad = args.find(L"--check-updates") != std::wstring_view::npos;
    settingsOnLoad = args.find(L"--show-vdd-guide") != std::wstring_view::npos;
    showCommand = show;
    const std::wstring mutexName =
        L"Local\\RemoteApp.NativePanel" + (isolated() ? L"." + std::to_wstring(apiPort()) : std::wstring());
    HANDLE mutex = CreateMutexW(nullptr, FALSE, mutexName.c_str());
    if (!mutex) return 1;
    if (GetLastError() == ERROR_ALREADY_EXISTS) {
        HWND existing = isolated() ? nullptr : FindWindowW(kClass, nullptr);
        if (existing) {
            ShowWindow(existing, IsIconic(existing) ? SW_RESTORE : SW_SHOW);
            SetForegroundWindow(existing);
            if (checkOnLoad) PostMessageW(existing, msgCheckUpdates, 0, 0);
        }
        CloseHandle(mutex);
        return 0;
    }
    const HRESULT com = CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);
    WNDCLASSW wc{};
    wc.lpfnWndProc = proc;
    wc.hInstance = instance;
    wc.lpszClassName = kClass;
    wc.hCursor = LoadCursorW(nullptr, IDC_ARROW);
    wc.hIcon = LoadIconW(instance, MAKEINTRESOURCEW(101));
    RegisterClassW(&wc);
    const DWORD style = WS_OVERLAPPED | WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX | WS_CLIPCHILDREN;
    window = CreateWindowExW(0, kClass, L"RemoteApp", style, CW_USEDEFAULT, CW_USEDEFAULT, kWidth, kHeight,
                             nullptr, nullptr, instance, nullptr);
    if (!window) {
        if (SUCCEEDED(com)) CoUninitialize();
        CloseHandle(mutex);
        return 1;
    }
    SetPropW(window, kPortProp, reinterpret_cast<HANDLE>(static_cast<uintptr_t>(apiPort())));
    fit();
    startView();
    MSG msg{};
    while (GetMessageW(&msg, nullptr, 0, 0) > 0) {
        TranslateMessage(&msg);
        DispatchMessageW(&msg);
    }
    if (background) DeleteObject(background);
    if (SUCCEEDED(com)) CoUninitialize();
    CloseHandle(mutex);
    return 0;
}
} // namespace tv
