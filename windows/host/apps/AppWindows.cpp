#include "AppWindows.h"
#include "input/OwnInput.h"
#include "json/Json.h"
#include <dwmapi.h>
#include <algorithm>
#include <cstdlib>
#include <cwchar>
#include <initializer_list>

namespace tv::appwin {
namespace {
bool cloaked(HWND window) {
    DWORD value = 0;
    return SUCCEEDED(DwmGetWindowAttribute(window, DWMWA_CLOAKED, &value, sizeof(value))) && value != 0;
}

bool classIs(HWND window, std::initializer_list<const wchar_t*> names) {
    wchar_t name[128]{};
    GetClassNameW(window, name, ARRAYSIZE(name));
    for (const wchar_t* item : names) if (!wcscmp(name, item)) return true;
    return false;
}

bool isListed(HWND window) {
    if (!IsWindowVisible(window) || cloaked(window)) return false;
    const LONG_PTR style = GetWindowLongPtrW(window, GWL_EXSTYLE);
    if (style & WS_EX_TOOLWINDOW) return false;
    if (GetWindow(window, GW_OWNER) && !(style & WS_EX_APPWINDOW)) return false;
    if (GetWindowTextLengthW(window) <= 0) return false;
    if (classIs(window, {L"Progman", L"WorkerW", L"Shell_TrayWnd", L"Shell_SecondaryTrayWnd"})) return false;
    DWORD pid = 0;
    GetWindowThreadProcessId(window, &pid);
    return pid != GetCurrentProcessId();
}

struct PopupSearch {
    HWND window;
    DWORD thread;
    bool active;
    RECT area;
};

BOOL CALLBACK addPopup(HWND candidate, LPARAM param) {
    auto& search = *reinterpret_cast<PopupSearch*>(param);
    if (candidate == search.window || !IsWindowVisible(candidate) || IsIconic(candidate)) return TRUE;
    if (GetWindowLongPtrW(candidate, GWL_EXSTYLE) & WS_EX_TRANSPARENT) return TRUE;
    if (classIs(candidate, {L"tooltips_class32", L"SysShadow"})) return TRUE;
    const bool owned = GetAncestor(candidate, GA_ROOTOWNER) == search.window;
    // Classic menus and drop-down lists have no owner; they belong to the thread that opened them.
    const bool menu = !owned && search.active &&
        GetWindowThreadProcessId(candidate, nullptr) == search.thread &&
        classIs(candidate, {L"#32768", L"ComboLBox", L"Xaml_WindowedPopupClass"});
    if ((!owned && !menu) || cloaked(candidate)) return TRUE;
    RECT frame{};
    if (frameOf(candidate, frame) && !IsRectEmpty(&frame)) UnionRect(&search.area, &search.area, &frame);
    return TRUE;
}
} // namespace

std::string idOf(HWND window) {
    return "win:" + std::to_string(static_cast<unsigned long>(HandleToULong(window)));
}

HWND find(const std::string& id) {
    if (!id.starts_with("win:") || id.size() > 14) return nullptr;
    char* end = nullptr;
    const unsigned long value = std::strtoul(id.c_str() + 4, &end, 10);
    if (!value || *end) return nullptr;
    HWND window = static_cast<HWND>(ULongToHandle(value));
    return IsWindow(window) && isListed(window) ? window : nullptr;
}

DWORD processOf(HWND window) {
    DWORD pid = 0;
    GetWindowThreadProcessId(window, &pid);
    if (classIs(window, {L"ApplicationFrameWindow"})) {
        if (HWND content = FindWindowExW(window, nullptr, L"Windows.UI.Core.CoreWindow", nullptr))
            GetWindowThreadProcessId(content, &pid);
    }
    return pid;
}

bool frameOf(HWND window, RECT& frame) {
    if (!IsWindow(window) || !IsWindowVisible(window) || IsIconic(window)) return false;
    if (FAILED(DwmGetWindowAttribute(window, DWMWA_EXTENDED_FRAME_BOUNDS, &frame, sizeof(frame))) &&
        !GetWindowRect(window, &frame)) return false;
    return frame.right - frame.left > 1 && frame.bottom - frame.top > 1;
}

std::vector<Window> list() {
    std::vector<HWND> handles;
    EnumWindows([](HWND window, LPARAM param) -> BOOL {
        if (isListed(window)) reinterpret_cast<std::vector<HWND>*>(param)->push_back(window);
        return TRUE;
    }, reinterpret_cast<LPARAM>(&handles));
    const HWND front = GetForegroundWindow();
    const HWND frontOwner = front ? GetAncestor(front, GA_ROOTOWNER) : nullptr;
    std::vector<Window> out;
    out.reserve(handles.size());
    for (HWND handle : handles) {
        Window item;
        item.handle = handle;
        item.title.resize(512);
        item.title.resize(static_cast<size_t>(std::max(0, GetWindowTextW(handle, item.title.data(), 512))));
        RECT frame{};
        if (!frameOf(handle, frame)) {
            WINDOWPLACEMENT placement{sizeof(placement)};
            if (GetWindowPlacement(handle, &placement)) frame = placement.rcNormalPosition;
        }
        item.width = static_cast<int>(frame.right - frame.left);
        item.height = static_cast<int>(frame.bottom - frame.top);
        item.focused = handle == front || handle == frontOwner;
        if (item.width > 1 && item.height > 1 && !item.title.empty()) out.push_back(std::move(item));
    }
    return out;
}

bool shownArea(HWND window, RECT& area, HMONITOR& monitor) {
    RECT frame{};
    if (cloaked(window) || !frameOf(window, frame)) return false;
    monitor = MonitorFromWindow(window, MONITOR_DEFAULTTONEAREST);
    MONITORINFO info{sizeof(info)};
    if (!monitor || !GetMonitorInfoW(monitor, &info)) return false;
    const HWND front = GetForegroundWindow();
    PopupSearch search{window, GetWindowThreadProcessId(window, nullptr),
                       front && GetAncestor(front, GA_ROOTOWNER) == window, frame};
    EnumWindows(addPopup, reinterpret_cast<LPARAM>(&search));
    return IntersectRect(&area, &search.area, &info.rcMonitor) &&
           area.right - area.left > 1 && area.bottom - area.top > 1;
}

bool raise(HWND window) {
    if (IsIconic(window)) ShowWindowAsync(window, SW_RESTORE);
    // Windows only lets the process behind the latest input change the front window.
    INPUT nothing{};
    nothing.type = INPUT_MOUSE;
    sendOwnInput(1, &nothing);
    HWND target = GetLastActivePopup(window);
    if (!target || !IsWindowVisible(target)) target = window;
    SetForegroundWindow(target);
    if (GetForegroundWindow() != target)
        SetWindowPos(window, HWND_TOP, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_ASYNCWINDOWPOS);
    RECT frame{};
    for (int waited = 0; waited < 500; waited += 20) {
        const bool visible = frameOf(window, frame);
        if (visible && (GetForegroundWindow() == target || waited >= 200)) return true;
        if (!IsWindow(window)) return false;
        Sleep(20);
    }
    return frameOf(window, frame);
}

std::string rectJson(HWND window, const std::string& displayId, const RECT& area, HMONITOR monitor) {
    MONITORINFO info{sizeof(info)};
    if (!GetMonitorInfoW(monitor, &info)) return {};
    const double width = info.rcMonitor.right - info.rcMonitor.left;
    const double height = info.rcMonitor.bottom - info.rcMonitor.top;
    if (width <= 0 || height <= 0) return {};
    auto doc = MutJsonDoc::object();
    doc.root().set("id", idOf(window))
              .set("displayId", displayId)
              .set("x", (area.left - info.rcMonitor.left) / width)
              .set("y", (area.top - info.rcMonitor.top) / height)
              .set("w", (area.right - area.left) / width)
              .set("h", (area.bottom - area.top) / height);
    return doc.dump();
}
} // namespace tv::appwin
