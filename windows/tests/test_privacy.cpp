// The privacy screen on a real desktop: what it covers, what it blocks, and that it always goes away by itself.
// Run as an administrator it starts itself again with the rights the service gives, to test the start menu too.
#include "input/OwnInput.h"
#include "privacy/Curtain.h"
#include <d3d11.h>
#include <dxgi1_2.h>
#include <tlhelp32.h>
#include <cstdint>
#include <cstdio>
#include <algorithm>
#include <cstdlib>
#include <cstring>
#include <string>
#include <vector>

using namespace tv;
namespace {
int failures = 0;
void check(bool ok, const char* what) {
    std::printf("%s %s\n", ok ? "ok  " : "FAIL", what);
    std::fflush(stdout);
    if (!ok) ++failures;
}

struct Picture { int width = 0, height = 0; std::vector<uint32_t> pixels; };

Picture photograph(const std::wstring& name) {
    const int x = GetSystemMetrics(SM_XVIRTUALSCREEN), y = GetSystemMetrics(SM_YVIRTUALSCREEN);
    Picture out{GetSystemMetrics(SM_CXVIRTUALSCREEN), GetSystemMetrics(SM_CYVIRTUALSCREEN), {}};
    out.pixels.resize(size_t(out.width) * out.height);
    HDC screen = GetDC(nullptr), memory = CreateCompatibleDC(screen);
    BITMAPINFO info{};
    info.bmiHeader = {sizeof(BITMAPINFOHEADER), out.width, -out.height, 1, 32, BI_RGB, 0, 0, 0, 0, 0};
    void* bits = nullptr;
    HBITMAP bitmap = CreateDIBSection(memory, &info, DIB_RGB_COLORS, &bits, nullptr, 0);
    const HGDIOBJ before = SelectObject(memory, bitmap);
    BitBlt(memory, 0, 0, out.width, out.height, screen, x, y, SRCCOPY | CAPTUREBLT);
    GdiFlush();
    memcpy(out.pixels.data(), bits, out.pixels.size() * 4);
    SelectObject(memory, before);
    DeleteObject(bitmap);
    DeleteDC(memory);
    ReleaseDC(nullptr, screen);
    if (!name.empty()) {
        const DWORD size = DWORD(out.pixels.size() * 4);
        BITMAPFILEHEADER head{0x4D42, sizeof(BITMAPFILEHEADER) + sizeof(BITMAPINFOHEADER) + size, 0, 0, sizeof(BITMAPFILEHEADER) + sizeof(BITMAPINFOHEADER)};
        HANDLE file = CreateFileW((name + L".bmp").c_str(), GENERIC_WRITE, 0, nullptr, CREATE_ALWAYS, 0, nullptr);
        DWORD done = 0;
        WriteFile(file, &head, sizeof(head), &done, nullptr);
        WriteFile(file, &info.bmiHeader, sizeof(BITMAPINFOHEADER), &done, nullptr);
        WriteFile(file, out.pixels.data(), size, &done, nullptr);
        CloseHandle(file);
    }
    return out;
}

// Percentage of the pixels that differ visibly.
int difference(const Picture& a, const Picture& b) {
    if (a.pixels.size() != b.pixels.size() || a.pixels.empty()) return 100;
    size_t changed = 0;
    for (size_t i = 0; i < a.pixels.size(); ++i) {
        int most = 0;
        for (int shift : {0, 8, 16}) most = (std::max)(most, std::abs(int(a.pixels[i] >> shift & 255) - int(b.pixels[i] >> shift & 255)));
        changed += most > 12;
    }
    return int(changed * 100 / a.pixels.size());
}

HWND cover() { return FindWindowW(L"RemoteApp.PrivacyScreen", nullptr); }

void press(WORD key, bool own) {
    for (DWORD flags : {DWORD(0), DWORD(KEYEVENTF_KEYUP)}) {
        INPUT event{};
        event.type = INPUT_KEYBOARD;
        event.ki.wVk = key;
        event.ki.dwFlags = flags;
        if (own) sendOwnInput(1, &event);
        else SendInput(1, &event, sizeof(event));
    }
}

bool moves(bool own) {
    SetCursorPos(200, 200);
    Sleep(50);
    INPUT event{};
    event.type = INPUT_MOUSE;
    event.mi.dx = event.mi.dy = 40;
    event.mi.dwFlags = MOUSEEVENTF_MOVE;
    if (own) sendOwnInput(1, &event);
    else SendInput(1, &event, sizeof(event));
    Sleep(150);
    POINT now{};
    GetCursorPos(&now);
    return now.x != 200 || now.y != 200;
}

bool holdsKey(bool own) {
    INPUT event{};
    event.type = INPUT_KEYBOARD;
    event.ki.wVk = VK_F15;
    if (own) sendOwnInput(1, &event);
    else SendInput(1, &event, sizeof(event));
    Sleep(100);
    const bool down = (GetAsyncKeyState(VK_F15) & 0x8000) != 0;
    event.ki.dwFlags = KEYEVENTF_KEYUP;
    sendOwnInput(1, &event);
    return down;
}

// What the first screen really shows, which GetCursorInfo does not tell: 1 or 0, or -1 if it cannot be found out.
int pointerShown() {
    static IDXGIOutputDuplication* screen = [] {
        IDXGIOutputDuplication* found = nullptr;
        IDXGIFactory1* factory = nullptr;
        if (FAILED(CreateDXGIFactory1(IID_PPV_ARGS(&factory)))) return found;
        IDXGIAdapter1* adapter = nullptr;
        for (UINT i = 0; !found && factory->EnumAdapters1(i, &adapter) == S_OK; ++i) {
            ID3D11Device* device = nullptr;
            IDXGIOutput* output = nullptr;
            D3D11CreateDevice(adapter, D3D_DRIVER_TYPE_UNKNOWN, nullptr, 0, nullptr, 0, D3D11_SDK_VERSION, &device, nullptr, nullptr);
            for (UINT j = 0; device && !found && adapter->EnumOutputs(j, &output) == S_OK; ++j) {
                DXGI_OUTPUT_DESC about{};
                IDXGIOutput1* modern = nullptr;
                output->GetDesc(&about);
                if (about.DesktopCoordinates.left || about.DesktopCoordinates.top || FAILED(output->QueryInterface(&modern))) continue;
                if (FAILED(modern->DuplicateOutput(device, &found))) found = nullptr;
            }
        }
        return found;
    }();
    // A hidden pointer that moves is no news to Windows, so the last answer holds until another one comes.
    static int shown = -1;
    for (int i = 0; screen && i < 15; ++i) {
        SetCursorPos(300 + i % 2 * 20, 300);
        Sleep(30);
        DXGI_OUTDUPL_FRAME_INFO frame{};
        IDXGIResource* picture = nullptr;
        if (FAILED(screen->AcquireNextFrame(100, &frame, &picture))) continue;
        if (frame.LastMouseUpdateTime.QuadPart) shown = frame.PointerPosition.Visible ? 1 : 0;
        if (picture) picture->Release();
        screen->ReleaseFrame();
    }
    std::printf("the pointer: %d\n", shown);
    return shown;
}

// Displays that just came or went keep moving windows and wallpaper for a while.
void waitForStillDesktop() {
    auto last = photograph(L"");
    for (int still = 0, tries = 0; still < 3 && tries < 40; ++tries) {
        Sleep(500);
        auto now = photograph(L"");
        const int changed = difference(last, now);
        if (changed) std::printf("the desktop still changes by %d%%\n", changed);
        still = changed ? 0 : still + 1;
        last = std::move(now);
    }
}

int run(bool service) {
    const std::wstring folder = L"smoke-out\\privacy-";
    CreateDirectoryW(L"smoke-out", nullptr);
    check(privacy::supported(), "this Windows supports it");
    check(privacy::coversShell() == service, service ? "has the rights of the service" : "has the rights of a normal program");
    waitForStillDesktop();
    const auto before = photograph(folder + (service ? L"desktop-service" : L"desktop"));
    check(moves(false) && holdsKey(false), "input works before");
    check(pointerShown() == 1, "the pointer shows before");

    std::string err;
    check(privacy::turnOn(&err) == privacy::Result::Ok, "turns on");
    if (!err.empty()) std::printf("%s\n", err.c_str());
    HWND window = cover();
    check(window && IsWindowVisible(window) && privacy::active(), "the cover is there");
    RECT area{};
    GetWindowRect(window, &area);
    check(area.left == GetSystemMetrics(SM_XVIRTUALSCREEN) && area.top == GetSystemMetrics(SM_YVIRTUALSCREEN) &&
          area.right - area.left == GetSystemMetrics(SM_CXVIRTUALSCREEN) && area.bottom - area.top == GetSystemMetrics(SM_CYVIRTUALSCREEN),
          "it lies over every screen");
    Sleep(500);
    privacy::keepUp();
    int changed = difference(before, photograph(folder + (service ? L"capture-service" : L"capture")));
    std::printf("a capture changed by %d%%\n", changed);
    check(changed <= 3, "a capture does not see it");
    check(pointerShown() == 0, "the pointer is hidden");
    CURSORINFO pointer{sizeof(pointer)};
    check(GetCursorInfo(&pointer) && (pointer.flags & CURSOR_SHOWING) && pointer.hCursor, "the viewer still learns its shape");
    check(!moves(false), "the mouse beside the computer is blocked");
    check(moves(true), "the viewer's mouse works");
    check(!holdsKey(false), "the keyboard beside the computer is blocked");
    check(holdsKey(true), "the viewer's keyboard works");

    // From here on the capture may see it, as an eye would.
    check(SetWindowDisplayAffinity(window, WDA_NONE), "made visible for the photo");
    Sleep(500);
    privacy::keepUp();
    const auto covered = photograph(folder + (service ? L"cover-service" : L"cover"));
    changed = difference(before, covered);
    std::printf("the cover changed %d%%\n", changed);
    check(changed >= 90, "the desktop cannot be seen");
    press(VK_LWIN, true);
    for (int i = 0; i < 5; ++i) { Sleep(500); privacy::keepUp(); }
    changed = difference(covered, photograph(folder + (service ? L"start-service" : L"start")));
    std::printf("the start menu changed %d%%\n", changed);
    if (service) check(changed <= 1, "the start menu stays below it");
    check(pointerShown() == 0, "the pointer stays hidden over the start menu");
    press(VK_ESCAPE, true);
    Sleep(700);

    privacy::turnOff();
    check(!cover() && !privacy::active(), "turns off");
    check(moves(false) && holdsKey(false), "input works again");
    check(pointerShown() == 1, "the pointer shows again");

    check(privacy::turnOn() == privacy::Result::Ok, "turns on again");
    Sleep(8000);
    check(privacy::active(), "stays for a while");
    Sleep(4500);
    check(!cover() && !privacy::active(), "goes away when nobody keeps it up");
    // The lock ends with it.
    check(moves(false) && holdsKey(false), "input works after that");
    check(pointerShown() == 1, "the pointer shows after that");
    check(privacy::turnOn() == privacy::Result::Ok, "turns on after that");
    privacy::turnOff();
    return failures;
}

HANDLE systemToken() {
    HANDLE own = nullptr;
    if (OpenProcessToken(GetCurrentProcess(), TOKEN_ADJUST_PRIVILEGES | TOKEN_QUERY, &own)) {
        TOKEN_PRIVILEGES rights{1, {{{}, SE_PRIVILEGE_ENABLED}}};
        LookupPrivilegeValueW(nullptr, SE_DEBUG_NAME, &rights.Privileges[0].Luid);
        AdjustTokenPrivileges(own, FALSE, &rights, 0, nullptr, nullptr);
        CloseHandle(own);
    }
    DWORD session = 0;
    ProcessIdToSessionId(GetCurrentProcessId(), &session);
    HANDLE list = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0), result = nullptr;
    PROCESSENTRY32W entry{sizeof(entry)};
    for (BOOL more = Process32FirstW(list, &entry); more && !result; more = Process32NextW(list, &entry)) {
        DWORD its = 0;
        if (_wcsicmp(entry.szExeFile, L"winlogon.exe") || !ProcessIdToSessionId(entry.th32ProcessID, &its) || its != session) continue;
        HANDLE process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, entry.th32ProcessID), token = nullptr;
        if (process && OpenProcessToken(process, TOKEN_DUPLICATE, &token)) {
            DuplicateTokenEx(token, MAXIMUM_ALLOWED, nullptr, SecurityImpersonation, TokenPrimary, &result);
            CloseHandle(token);
        }
        if (process) CloseHandle(process);
    }
    CloseHandle(list);
    return result;
}

// What Service.cpp does when it starts the host.
void runAsService() {
    HANDLE token = systemToken(), impersonation = nullptr;
    if (!token) return check(false, "could not get the rights of the service");
    DuplicateTokenEx(token, MAXIMUM_ALLOWED, nullptr, SecurityImpersonation, TokenImpersonation, &impersonation);
    TOKEN_PRIVILEGES rights{1, {{{}, SE_PRIVILEGE_ENABLED}}};
    for (const wchar_t* name : {SE_TCB_NAME, SE_ASSIGNPRIMARYTOKEN_NAME, SE_INCREASE_QUOTA_NAME}) {
        LookupPrivilegeValueW(nullptr, name, &rights.Privileges[0].Luid);
        AdjustTokenPrivileges(impersonation, FALSE, &rights, 0, nullptr, nullptr);
    }
    SetThreadToken(nullptr, impersonation);
    DWORD uiAccess = 1;
    check(SetTokenInformation(token, TokenUIAccess, &uiAccess, sizeof(uiAccess)), "asks for the rights of the service");
    wchar_t self[MAX_PATH];
    GetModuleFileNameW(nullptr, self, MAX_PATH);
    std::wstring command = L"\"" + std::wstring(self) + L"\" --service";
    STARTUPINFOW start{sizeof(start)};
    start.lpDesktop = const_cast<wchar_t*>(L"winsta0\\default");
    start.dwFlags = STARTF_USESTDHANDLES;
    start.hStdOutput = start.hStdError = GetStdHandle(STD_OUTPUT_HANDLE);
    SetHandleInformation(start.hStdOutput, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT);
    PROCESS_INFORMATION process{};
    const bool started = CreateProcessAsUserW(token, nullptr, command.data(), nullptr, nullptr, TRUE, 0, nullptr, nullptr, &start, &process);
    RevertToSelf();
    check(started, "starts with the rights of the service");
    if (!started) return;
    DWORD code = 1;
    if (WaitForSingleObject(process.hProcess, 90000) == WAIT_OBJECT_0) GetExitCodeProcess(process.hProcess, &code);
    else TerminateProcess(process.hProcess, 1);
    check(code == 0, "passes with the rights of the service");
    CloseHandle(process.hThread);
    CloseHandle(process.hProcess);
}
} // namespace

int main(int count, char**) {
    SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    run(count > 1);
    if (count == 1) runAsService();
    std::printf("%s\n", failures ? "FAILED" : "PASS");
    return failures ? 1 : 0;
}
