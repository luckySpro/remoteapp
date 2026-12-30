#include "PrimaryDisplay.h"
#include "VirtualDisplay.h"
#include "apps/AppWindows.h"
#include <windows.h>
#include <algorithm>
#include <atomic>
#include <string>
#include <vector>

namespace tv::primary {
namespace {
constexpr auto key = L"Software\\RemoteApp";
constexpr auto value = L"PrimaryBeforeVirtual";

struct Attached {
    std::wstring name;
    bool primary = false;
    bool isVirtual = false;
};

std::vector<Attached> attached() {
    std::vector<Attached> out;
    DISPLAY_DEVICEW device{};
    device.cb = sizeof(device);
    for (DWORD i = 0; EnumDisplayDevicesW(nullptr, i, &device, 0); ++i) {
        if (!(device.StateFlags & DISPLAY_DEVICE_ATTACHED_TO_DESKTOP)) continue;
        out.push_back({device.DeviceName, (device.StateFlags & DISPLAY_DEVICE_PRIMARY_DEVICE) != 0,
                       vdd::isVirtualOutput(device.DeviceName)});
    }
    return out;
}

const Attached* primaryOf(const std::vector<Attached>& list) {
    for (const auto& item : list) if (item.primary) return &item;
    return nullptr;
}

// The monitor itself, because names such as \\.\DISPLAY1 can change when the driver reloads.
std::wstring identity(const std::wstring& name) {
    DISPLAY_DEVICEW monitor{};
    monitor.cb = sizeof(monitor);
    return EnumDisplayDevicesW(name.c_str(), 0, &monitor, EDD_GET_DEVICE_INTERFACE_NAME) ? monitor.DeviceID : L"";
}

std::wstring remembered() {
    wchar_t text[512]{};
    DWORD size = sizeof(text);
    return RegGetValueW(HKEY_CURRENT_USER, key, value, RRF_RT_REG_SZ, nullptr, text, &size) == ERROR_SUCCESS ? text : L"";
}

void forget() { RegDeleteKeyValueW(HKEY_CURRENT_USER, key, value); }

// The primary display is the one at 0,0, so the whole arrangement is shifted. Nothing is saved to the display
// settings of Windows: a restart returns to the person's own arrangement.
bool makePrimary(const std::wstring& name) {
    UINT32 pathCount = 0, modeCount = 0;
    if (GetDisplayConfigBufferSizes(QDC_ONLY_ACTIVE_PATHS, &pathCount, &modeCount) != ERROR_SUCCESS) return false;
    std::vector<DISPLAYCONFIG_PATH_INFO> paths(pathCount);
    std::vector<DISPLAYCONFIG_MODE_INFO> modes(modeCount);
    if (QueryDisplayConfig(QDC_ONLY_ACTIVE_PATHS, &pathCount, paths.data(), &modeCount, modes.data(), nullptr) != ERROR_SUCCESS)
        return false;
    paths.resize(pathCount);
    modes.resize(modeCount);
    POINTL origin{};
    bool found = false;
    for (const auto& path : paths) {
        DISPLAYCONFIG_SOURCE_DEVICE_NAME source{};
        source.header.type = DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME;
        source.header.size = sizeof(source);
        source.header.adapterId = path.sourceInfo.adapterId;
        source.header.id = path.sourceInfo.id;
        if (DisplayConfigGetDeviceInfo(&source.header) != ERROR_SUCCESS ||
            _wcsicmp(source.viewGdiDeviceName, name.c_str()) != 0 || path.sourceInfo.modeInfoIdx >= modes.size()) continue;
        origin = modes[path.sourceInfo.modeInfoIdx].sourceMode.position;
        found = true;
        break;
    }
    if (!found) return false;
    for (auto& mode : modes) {
        if (mode.infoType != DISPLAYCONFIG_MODE_INFO_TYPE_SOURCE) continue;
        mode.sourceMode.position.x -= origin.x;
        mode.sourceMode.position.y -= origin.y;
    }
    if (SetDisplayConfig(pathCount, paths.data(), modeCount, modes.data(),
                         SDC_APPLY | SDC_USE_SUPPLIED_DISPLAY_CONFIG | SDC_ALLOW_CHANGES) != ERROR_SUCCESS) return false;
    for (int i = 0; i < 20; ++i) {
        const auto list = attached();
        const auto* now = primaryOf(list);
        if (now && _wcsicmp(now->name.c_str(), name.c_str()) == 0) return true;
        Sleep(100);
    }
    return false;
}

bool workArea(const std::wstring& name, RECT& area) {
    struct Search { const std::wstring& name; RECT& area; bool found; } search{name, area, false};
    EnumDisplayMonitors(nullptr, nullptr, [](HMONITOR monitor, HDC, LPRECT, LPARAM param) -> BOOL {
        auto& wanted = *reinterpret_cast<Search*>(param);
        MONITORINFOEXW info{};
        info.cbSize = sizeof(info);
        if (!GetMonitorInfoW(monitor, &info) || _wcsicmp(info.szDevice, wanted.name.c_str()) != 0) return TRUE;
        // In the coordinates of WINDOWPLACEMENT, which leave out a taskbar at the top or the left.
        wanted.area = info.rcWork;
        OffsetRect(&wanted.area, info.rcMonitor.left - info.rcWork.left, info.rcMonitor.top - info.rcWork.top);
        wanted.found = true;
        return FALSE;
    }, reinterpret_cast<LPARAM>(&search));
    return search.found;
}

std::wstring screenOf(HWND window) {
    MONITORINFOEXW info{};
    info.cbSize = sizeof(info);
    return GetMonitorInfoW(MonitorFromWindow(window, MONITOR_DEFAULTTONEAREST), &info) ? info.szDevice : L"";
}

struct Moving {
    HWND handle;
    WINDOWPLACEMENT placement;
};

// The windows on a display, with their place relative to its work area. Read before the arrangement changes, because
// Windows shifts the coordinates of open windows a moment later.
std::vector<Moving> windowsOn(const std::wstring& name) {
    std::vector<Moving> out;
    RECT area{};
    if (!workArea(name, area)) return out;
    for (const auto& item : appwin::list()) {
        if (_wcsicmp(screenOf(item.handle).c_str(), name.c_str()) != 0) continue;
        Moving moving{item.handle, {}};
        moving.placement.length = sizeof(moving.placement);
        if (!GetWindowPlacement(item.handle, &moving.placement)) continue;
        OffsetRect(&moving.placement.rcNormalPosition, -area.left, -area.top);
        out.push_back(moving);
    }
    return out;
}

// Only asynchronous calls: a program that hangs must not hold up the host.
void place(const Moving& moving, const RECT& target) {
    WINDOWPLACEMENT placement = moving.placement;
    const RECT old = placement.rcNormalPosition;
    const LONG width = std::min(old.right - old.left, target.right - target.left);
    const LONG height = std::min(old.bottom - old.top, target.bottom - target.top);
    const LONG left = std::clamp(target.left + old.left, target.left, target.right - width);
    const LONG top = std::clamp(target.top + old.top, target.top, target.bottom - height);
    placement.rcNormalPosition = {left, top, left + width, top + height};
    placement.flags |= WPF_ASYNCWINDOWPLACEMENT;
    const bool maximized = placement.showCmd == SW_SHOWMAXIMIZED;
    placement.showCmd = placement.showCmd == SW_SHOWMINIMIZED ? SW_SHOWMINNOACTIVE : SW_SHOWNOACTIVATE;
    SetWindowPlacement(moving.handle, &placement);
    if (maximized) ShowWindowAsync(moving.handle, SW_SHOWMAXIMIZED);
}

// Windows moves the windows itself while the new arrangement settles, so check until they stay.
void bring(const std::vector<Moving>& windows, const std::wstring& to) {
    int quiet = 0;
    for (int i = 0; i < 8 && quiet < 3 && !windows.empty(); ++i) {
        Sleep(200);
        RECT target{};
        if (!workArea(to, target)) continue;
        bool moved = false;
        for (const auto& item : windows) {
            if (!IsWindow(item.handle) || _wcsicmp(screenOf(item.handle).c_str(), to.c_str()) == 0) continue;
            place(item, target);
            moved = true;
        }
        quiet = moved ? 0 : quiet + 1;
    }
}
} // namespace

bool giveToVirtual() {
    const auto list = attached();
    const auto* before = primaryOf(list);
    const auto wanted = std::find_if(list.begin(), list.end(), [](const auto& item) { return item.isVirtual; });
    if (!before || wanted == list.end()) return false;
    if (before->isVirtual) return true;
    // Remembered first, so that a crash in between still finds its way back.
    // An earlier note whose display is still missing stays: that one was the person's own choice.
    const std::wstring id = remembered().empty() ? identity(before->name) : remembered();
    if (id.empty() || RegSetKeyValueW(HKEY_CURRENT_USER, key, value, REG_SZ, id.c_str(),
                                      static_cast<DWORD>((id.size() + 1) * sizeof(wchar_t))) != ERROR_SUCCESS) return false;
    const auto windows = windowsOn(before->name);
    if (!makePrimary(wanted->name)) {
        restore();
        return false;
    }
    bring(windows, wanted->name);
    return true;
}

bool restore() {
    const std::wstring id = remembered();
    if (id.empty()) return true;
    const auto list = attached();
    const auto* before = primaryOf(list);
    if (!before) return false;
    const Attached* wanted = nullptr;
    const Attached* fallback = nullptr;
    for (const auto& item : list) {
        if (item.isVirtual) continue;
        fallback = &item;
        if (identity(item.name) == id) wanted = &item;
    }
    // Without another display the virtual one has to stay. The host asks again until one is back.
    if (!wanted && !fallback) return false;
    const Attached* target = wanted ? wanted : before->isVirtual ? fallback : nullptr;
    if (target && !target->primary) {
        const auto windows = windowsOn(before->name);
        if (!makePrimary(target->name)) return false;
        bring(windows, target->name);
    }
    // The remembered monitor may only be asleep, so the host asks again for about a minute.
    static std::atomic<int> missing{0};
    if (!wanted && ++missing < 20) return false;
    missing = 0;
    forget();
    return true;
}
} // namespace tv::primary
