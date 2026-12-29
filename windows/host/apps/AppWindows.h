#pragma once
#include <windows.h>
#include <string>
#include <vector>

// Finding, raising and measuring the windows of the person's applications.
namespace tv::appwin {
struct Window {
    HWND handle{};
    std::wstring title;
    int width = 0;
    int height = 0;
    bool focused = false;
};

std::vector<Window> list();
std::string idOf(HWND window);
// The listed window with this id, or nullptr once it is gone.
HWND find(const std::string& id);
// The visible frame without its shadow. Fails for minimized and hidden windows.
bool frameOf(HWND window, RECT& frame);
// The frame together with its open menus and dialogs, cut to the monitor the window is on.
bool shownArea(HWND window, RECT& area, HMONITOR& monitor);
// Restores the window if needed, brings it to the front and waits until it can be measured.
bool raise(HWND window);
// {"id","displayId","x","y","w","h"} with the area as fractions of its monitor.
std::string rectJson(HWND window, const std::string& displayId, const RECT& area, HMONITOR monitor);
// The process that owns the content; Store applications live inside a frame of another process.
DWORD processOf(HWND window);
} // namespace tv::appwin
