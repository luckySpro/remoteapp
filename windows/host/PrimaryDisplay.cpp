#include "PrimaryDisplay.h"
#include "VirtualDisplay.h"
#include "apps/AppWindows.h"
#include <windows.h>
#include <algorithm>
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
        wanted.area = info.rcWork;
        wanted.found = true;
        return FALSE;
    }, reinterpret_cast<LPARAM>(&search));
    return search.found;
}

// Only asynchronous calls: a program that hangs must not hold up the host.
void moveWindows(const std::wstring& from, const std::wstring& to) {
    Sleep(200); // Windows and Explorer first settle the new arrangement
    RECT source{}, target{};
    if (!workArea(from, source) || !workArea(to, target)) return;
    for (const auto& item : appwin::list()) {
        MONITORINFOEXW info{};
        info.cbSize = sizeof(info);
        if (!GetMonitorInfoW(MonitorFromWindow(item.handle, MONITOR_DEFAULTTONEAREST), &info) ||
            _wcsicmp(info.szDevice, from.c_str()) != 0) continue;
        WINDOWPLACEMENT placement{};
        placement.length = sizeof(placement);
        if (!GetWindowPlacement(item.handle, &placement)) continue;
        const RECT old = placement.rcNormalPosition;
        const LONG width = std::min(old.right - old.left, target.right - target.left);
        const LONG height = std::min(old.bottom - old.top, target.bottom - target.top);
        const LONG left = std::clamp(target.left + old.left - source.left, target.left, target.right - width);
        const LONG top = std::clamp(target.top + old.top - source.top, target.top, target.bottom - height);
        placement.rcNormalPosition = {left, top, left + width, top + height};
        placement.flags |= WPF_ASYNCWINDOWPLACEMENT;
        const bool maximized = placement.showCmd == SW_SHOWMAXIMIZED;
        placement.showCmd = placement.showCmd == SW_SHOWMINIMIZED ? SW_SHOWMINNOACTIVE : SW_SHOWNOACTIVATE;
        SetWindowPlacement(item.handle, &placement);
        if (maximized) ShowWindowAsync(item.handle, SW_SHOWMAXIMIZED);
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
    const std::wstring id = identity(before->name);
    if (id.empty() || RegSetKeyValueW(HKEY_CURRENT_USER, key, value, REG_SZ, id.c_str(),
                                      static_cast<DWORD>((id.size() + 1) * sizeof(wchar_t))) != ERROR_SUCCESS) return false;
    if (!makePrimary(wanted->name)) {
        restore();
        return false;
    }
    moveWindows(before->name, wanted->name);
    return true;
}

bool restore() {
    const std::wstring id = remembered();
    if (id.empty()) return true;
    const auto list = attached();
    const auto* before = primaryOf(list);
    if (!before) return false;
    const Attached* wanted = nullptr;
    for (const auto& item : list) {
        if (item.isVirtual) continue;
        if (!wanted || identity(item.name) == id) wanted = &item;
    }
    // Without another display the virtual one has to stay; Windows chooses again when a monitor is connected.
    if (before->isVirtual && wanted) {
        if (!makePrimary(wanted->name)) return false;
        moveWindows(before->name, wanted->name);
    }
    forget();
    return true;
}
} // namespace tv::primary
