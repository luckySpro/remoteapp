#pragma once
#include <windows.h>
#include <condition_variable>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

namespace tv::apps {
struct App {
    std::string id; // "app:" + the name the Windows start menu uses
    std::wstring name;
};

// The start menu entries, read in the background because the first read can take a second.
class Catalog {
public:
    ~Catalog();
    void refresh();
    std::vector<App> list();
private:
    std::mutex mutex_;
    std::condition_variable ready_;
    std::vector<App> apps_;
    ULONGLONG readAt_ = 0;
    bool reading_ = false;
    std::thread worker_;
};

std::wstring nameOf(HWND window);
// The start menu entry a window belongs to, or the window's own id.
std::string appIdOf(HWND window, const std::wstring& name, const std::vector<App>& apps);
bool start(const App& app);

std::string appIconPng(const App& app);
std::string windowIconPng(HWND window);
std::string windowJpeg(HWND window);
std::string displayJpeg(const RECT& bounds);
} // namespace tv::apps
