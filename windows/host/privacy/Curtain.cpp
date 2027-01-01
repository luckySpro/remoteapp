#include "Curtain.h"
#include "I18n.h"
#include "SettingsStore.h"
#include "Tailnet.h"
#include "../../../shared/CurtainArt.h"
#include "input/OwnInput.h"
#include "media/DesktopSync.h"
#include <objidl.h>
#include <shlwapi.h>
#include <realtimeapiset.h>
#include <algorithm>
#include <atomic>
#include <bitset>
#include <cstdio>
#include <mutex>
#include <thread>
#include <vector>
namespace Gdiplus { using std::max; using std::min; }
#include <gdiplus.h>

namespace tv::privacy {
namespace {
constexpr DWORD kExcludeFromCapture = 0x11; // WDA_EXCLUDEFROMCAPTURE
constexpr uint64_t kLeaseMs = 10000;
constexpr uint64_t kPictureMs = 60000;
constexpr UINT_PTR kTick = 1;

// Time the computer spent asleep does not count.
uint64_t awakeMs() {
    ULONGLONG time = 0;
    QueryUnbiasedInterruptTime(&time);
    return time / 10000;
}

// ---------- the lock on the keyboard and mouse ----------

// Keys and buttons that were already down get their release through, or they would stay down for good.
std::bitset<256> heldBefore;

bool passes(ULONG_PTR mark) { return mark == kOwnInput; }

bool isLateRelease(UINT key, bool up) {
    if (!up || key > 255 || !heldBefore[key]) return false;
    heldBefore[key] = false;
    return true;
}

LRESULT CALLBACK onKey(int code, WPARAM message, LPARAM data) {
    if (code == HC_ACTION) {
        const auto& key = *reinterpret_cast<const KBDLLHOOKSTRUCT*>(data);
        if (!passes(key.dwExtraInfo) && !isLateRelease(key.vkCode, message == WM_KEYUP || message == WM_SYSKEYUP)) return 1;
    }
    return CallNextHookEx(nullptr, code, message, data);
}

LRESULT CALLBACK onMouse(int code, WPARAM message, LPARAM data) {
    if (code == HC_ACTION) {
        const auto& mouse = *reinterpret_cast<const MSLLHOOKSTRUCT*>(data);
        // Windows repeats pen strokes as mouse events under this mark, also those of the viewer.
        const bool pen = (mouse.dwExtraInfo & 0xFFFFFF00u) == 0xFF515700u;
        UINT button = 0;
        if (message == WM_LBUTTONUP) button = VK_LBUTTON;
        else if (message == WM_RBUTTONUP) button = VK_RBUTTON;
        else if (message == WM_MBUTTONUP) button = VK_MBUTTON;
        else if (message == WM_XBUTTONUP) button = HIWORD(mouse.mouseData) == XBUTTON1 ? VK_XBUTTON1 : VK_XBUTTON2;
        if (!pen && !passes(mouse.dwExtraInfo) && !(button && isLateRelease(button, true))) return 1;
    }
    return CallNextHookEx(nullptr, code, message, data);
}

struct Hooks {
    HHOOK key = nullptr, mouse = nullptr;
    bool set() {
        const HINSTANCE module = GetModuleHandleW(nullptr);
        const HHOOK oldKey = key, oldMouse = mouse;
        key = SetWindowsHookExW(WH_KEYBOARD_LL, onKey, module, 0);
        mouse = SetWindowsHookExW(WH_MOUSE_LL, onMouse, module, 0);
        if (oldKey) UnhookWindowsHookEx(oldKey);
        if (oldMouse) UnhookWindowsHookEx(oldMouse);
        return key && mouse;
    }
    ~Hooks() {
        if (key) UnhookWindowsHookEx(key);
        if (mouse) UnhookWindowsHookEx(mouse);
    }
};

// ---------- the pointer ----------

// Windows draws it above every window, so it would show what the viewer does. The viewer draws a pointer of its own, and
// GetCursorInfo still tells its shape. Windows brings the pointer back when this process ends.
class HiddenPointer {
    using Call = BOOL(WINAPI*)();
    using Show = BOOL(WINAPI*)(BOOL);
    HMODULE library_ = LoadLibraryExW(L"Magnification.dll", nullptr, LOAD_LIBRARY_SEARCH_SYSTEM32);
    Show show_ = nullptr;
    Call end_ = nullptr;

public:
    HiddenPointer() {
        if (!library_) return;
        const auto find = [&](const char* name) { return reinterpret_cast<void*>(GetProcAddress(library_, name)); };
        const auto start = reinterpret_cast<Call>(find("MagInitialize"));
        const auto show = reinterpret_cast<Show>(find("MagShowSystemCursor"));
        end_ = reinterpret_cast<Call>(find("MagUninitialize"));
        if (!start || !show || !end_ || !start()) return;
        show_ = show;
        keep();
    }
    HiddenPointer(const HiddenPointer&) = delete;
    HiddenPointer& operator=(const HiddenPointer&) = delete;
    void keep() const { if (show_) show_(FALSE); }
    ~HiddenPointer() {
        if (show_) {
            show_(TRUE);
            end_();
        }
        if (library_) FreeLibrary(library_);
    }
};

// ---------- the picture ----------

Gdiplus::Color solid(uint32_t colour) { return Gdiplus::Color(255, BYTE(colour >> 16), BYTE(colour >> 8), BYTE(colour)); }

struct Painter {
    Gdiplus::Graphics& g;
    const wchar_t* family;

    static Painter& from(void* context) { return *static_cast<Painter*>(context); }

    void fill(const Gdiplus::Color& colour, double x, double y, double w, double h, double radius) {
        Gdiplus::SolidBrush brush(colour);
        if (radius <= 0) {
            g.SetSmoothingMode(Gdiplus::SmoothingModeNone);
            g.FillRectangle(&brush, float(x), float(y), float(w), float(h));
            g.SetSmoothingMode(Gdiplus::SmoothingModeAntiAlias);
            return;
        }
        const float d = float(std::min(radius * 2, std::min(w, h))), r = float(x + w) - d, b = float(y + h) - d;
        Gdiplus::GraphicsPath path;
        path.AddArc(float(x), float(y), d, d, 180, 90);
        path.AddArc(r, float(y), d, d, 270, 90);
        path.AddArc(r, b, d, d, 0, 90);
        path.AddArc(float(x), b, d, d, 90, 90);
        path.CloseFigure();
        g.FillPath(&brush, &path);
    }
    static void rect(void* c, uint32_t colour, double x, double y, double w, double h, double radius) {
        from(c).fill(solid(colour), x, y, w, h, radius);
    }
    static void shade(void* c, double opacity, double x, double y, double w, double h, double radius) {
        from(c).fill(Gdiplus::Color(BYTE(opacity * 255 + 0.5), 0, 0, 0), x, y, w, h, radius);
    }
    static void disc(void* c, uint32_t colour, double x, double y, double radius, const double clip[4]) {
        auto& g = from(c).g;
        Gdiplus::SolidBrush brush(solid(colour));
        g.SetClip(Gdiplus::RectF(float(clip[0]), float(clip[1]), float(clip[2]), float(clip[3])));
        g.FillEllipse(&brush, float(x - radius), float(y - radius), float(radius * 2), float(radius * 2));
        g.ResetClip();
    }
    static void triangle(void* c, uint32_t colour, const double p[6]) {
        const Gdiplus::PointF points[3] = {{float(p[0]), float(p[1])}, {float(p[2]), float(p[3])}, {float(p[4]), float(p[5])}};
        Gdiplus::SolidBrush brush(solid(colour));
        from(c).g.FillPolygon(&brush, points, 3);
    }
    static double measure(void* c, const char* text, double size, int bold) {
        auto& self = from(c);
        const std::wstring wide = i18n::toWide(text);
        const Gdiplus::Font font(self.family, float(size), bold ? Gdiplus::FontStyleBold : Gdiplus::FontStyleRegular, Gdiplus::UnitPixel);
        Gdiplus::RectF box;
        self.g.MeasureString(wide.c_str(), int(wide.size()), &font, Gdiplus::PointF(0, 0), Gdiplus::StringFormat::GenericTypographic(), &box);
        return box.Width;
    }
    static void text(void* c, uint32_t colour, const char* text, double x, double y, double size, int bold) {
        auto& self = from(c);
        const std::wstring wide = i18n::toWide(text);
        const Gdiplus::Font font(self.family, float(size), bold ? Gdiplus::FontStyleBold : Gdiplus::FontStyleRegular, Gdiplus::UnitPixel);
        Gdiplus::StringFormat format(Gdiplus::StringFormat::GenericTypographic());
        format.SetLineAlignment(Gdiplus::StringAlignmentCenter);
        Gdiplus::SolidBrush brush(solid(colour));
        self.g.DrawString(wide.c_str(), int(wide.size()), &font, Gdiplus::PointF(float(x), float(y)), &format, &brush);
    }
};

const wchar_t* familyFor(const std::string& language) {
    if (language == "zh-Hans") return L"Microsoft YaHei UI";
    if (language == "zh-Hant") return L"Microsoft JhengHei UI";
    if (language == "ja") return L"Yu Gothic UI";
    if (language == "ko") return L"Malgun Gothic";
    return L"Segoe UI";
}

struct Cover {
    HWND window = nullptr;
    HANDLE stop = nullptr;
    uint32_t seed = 0;
    std::string language;
    ra_curtain_words words{};
    std::string picture; // the file the person chose, or empty

    void draw(HDC target, int width, int height) {
        Gdiplus::Graphics g(target);
        g.SetSmoothingMode(Gdiplus::SmoothingModeAntiAlias);
        g.SetPixelOffsetMode(Gdiplus::PixelOffsetModeHalf);
        g.SetTextRenderingHint(Gdiplus::TextRenderingHintAntiAliasGridFit);
        bool own = false;
        if (!picture.empty()) {
            if (IStream* stream = SHCreateMemStream(reinterpret_cast<const BYTE*>(picture.data()), UINT(picture.size()))) {
                {
                    Gdiplus::Image image(stream);
                    const double iw = image.GetWidth(), ih = image.GetHeight();
                    if (image.GetLastStatus() == Gdiplus::Ok && iw > 0 && ih > 0) {
                        const double scale = std::max(width / iw, height / ih), w = iw * scale, h = ih * scale;
                        g.Clear(solid(0x12183a));
                        g.SetInterpolationMode(Gdiplus::InterpolationModeHighQualityBilinear);
                        own = g.DrawImage(&image, float((width - w) / 2), float((height - h) / 2), float(w), float(h)) == Gdiplus::Ok;
                    }
                }
                stream->Release();
            }
        }
        Painter painter{g, familyFor(language)};
        const ra_curtain_pen pen{&painter, Painter::rect, Painter::disc, Painter::triangle, Painter::shade, Painter::text, Painter::measure};
        ra_curtain_draw(&pen, width, height, seed, &words, own);
    }

    // Each screen gets a picture of its own size. `soft` fades from what is there now.
    void paint(HDC dc, bool soft) {
        std::vector<RECT> screens;
        EnumDisplayMonitors(nullptr, nullptr, [](HMONITOR, HDC, LPRECT area, LPARAM list) -> BOOL {
            reinterpret_cast<std::vector<RECT>*>(list)->push_back(*area);
            return TRUE;
        }, reinterpret_cast<LPARAM>(&screens));
        POINT origin{};
        ClientToScreen(window, &origin);
        for (const RECT& area : screens) {
            const int w = area.right - area.left, h = area.bottom - area.top, x = area.left - origin.x, y = area.top - origin.y;
            HDC memory = CreateCompatibleDC(dc);
            HBITMAP bitmap = CreateCompatibleBitmap(dc, w, h);
            if (memory && bitmap) {
                const HGDIOBJ before = SelectObject(memory, bitmap);
                draw(memory, w, h);
                GdiFlush();
                constexpr int kSteps = 30;
                for (int i = 0; soft && i < kSteps && WaitForSingleObject(stop, 16) == WAIT_TIMEOUT; ++i) {
                    // Over what the last step left, so this only needs the new picture in memory.
                    const BLENDFUNCTION blend{AC_SRC_OVER, 0, BYTE(255 / (kSteps - i)), 0};
                    GdiAlphaBlend(dc, x, y, w, h, memory, 0, 0, w, h, blend);
                    GdiFlush();
                }
                BitBlt(dc, x, y, w, h, memory, 0, 0, SRCCOPY);
                SelectObject(memory, before);
            }
            if (bitmap) DeleteObject(bitmap);
            if (memory) DeleteDC(memory);
        }
    }

    void fit() const {
        SetWindowPos(window, HWND_TOPMOST, GetSystemMetrics(SM_XVIRTUALSCREEN), GetSystemMetrics(SM_YVIRTUALSCREEN),
                     GetSystemMetrics(SM_CXVIRTUALSCREEN), GetSystemMetrics(SM_CYVIRTUALSCREEN), SWP_NOACTIVATE);
        InvalidateRect(window, nullptr, FALSE);
    }
};

LRESULT CALLBACK coverProc(HWND window, UINT message, WPARAM wide, LPARAM data) {
    auto* cover = reinterpret_cast<Cover*>(GetWindowLongPtrW(window, GWLP_USERDATA));
    switch (message) {
    case WM_PAINT: {
        PAINTSTRUCT area;
        HDC dc = BeginPaint(window, &area);
        if (cover) cover->paint(dc, false);
        EndPaint(window, &area);
        return 0;
    }
    case WM_ERASEBKGND: return 1;
    case WM_NCHITTEST: return HTTRANSPARENT;
    case WM_MOUSEACTIVATE: return MA_NOACTIVATE;
    case WM_DISPLAYCHANGE:
    case WM_DPICHANGED:
        if (cover) cover->fit();
        return 0;
    case WM_CLOSE: return 0; // only turnOff ends it
    default: return DefWindowProcW(window, message, wide, data);
    }
}

// ---------- both together ----------

struct Curtain {
    std::mutex mutex; // held by turnOn and turnOff
    std::thread cover, lock;
    HANDLE stop = nullptr, ready = nullptr;
    std::atomic<bool> up{false}, failed{false};
    std::atomic<uint64_t> heard{0};

    ~Curtain() { end(); }

    void end() {
        if (stop) SetEvent(stop);
        if (cover.joinable()) cover.join();
        if (lock.joinable()) lock.join();
        up = false;
        for (HANDLE* handle : {&stop, &ready}) {
            if (*handle) CloseHandle(*handle);
            *handle = nullptr;
        }
    }

    void runCover() {
        syncThreadInputDesktop();
        SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        Gdiplus::GdiplusStartupInput input;
        ULONG_PTR token = 0;
        const bool drawing = Gdiplus::GdiplusStartup(&token, &input, nullptr) == Gdiplus::Ok;
        Cover state;
        state.stop = stop;
        if (drawing) showCover(state);
        failed = !state.window;
        SetEvent(ready);
        if (state.window) {
            up = true;
            const HiddenPointer pointer; // used on this thread only
            uint64_t changed = awakeMs();
            while (WaitForSingleObject(stop, 0) == WAIT_TIMEOUT) {
                MsgWaitForMultipleObjects(1, &stop, FALSE, INFINITE, QS_ALLINPUT);
                MSG message;
                while (PeekMessageW(&message, nullptr, 0, 0, PM_REMOVE)) {
                    if (message.message == WM_TIMER && message.hwnd == state.window) {
                        const uint64_t now = awakeMs();
                        if (now > heard + kLeaseMs) SetEvent(stop);
                        pointer.keep();
                        // Other windows that stay on top may have come later.
                        SetWindowPos(state.window, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
                        if (state.picture.empty() && now > changed + kPictureMs) {
                            changed = now;
                            ++state.seed;
                            if (HDC dc = GetDC(state.window)) {
                                state.paint(dc, true);
                                ReleaseDC(state.window, dc);
                            }
                        }
                        continue;
                    }
                    DispatchMessageW(&message);
                }
            }
            DestroyWindow(state.window);
            up = false;
        }
        if (drawing) Gdiplus::GdiplusShutdown(token);
    }

    static void showCover(Cover& state) {
        SYSTEMTIME now;
        GetLocalTime(&now);
        char since[16];
        std::snprintf(since, sizeof(since), "%02d:%02d", now.wHour, now.wMinute);
        state.language = resolvedLanguage();
        ra_curtain_make_words(&state.words, state.language.c_str(), deviceName().c_str(), since);
        state.picture = settings::readPrivacyPicture();
        LARGE_INTEGER random;
        QueryPerformanceCounter(&random);
        state.seed = static_cast<uint32_t>(random.QuadPart) * 2654435761u >> 4;

        WNDCLASSEXW type{sizeof(type)};
        type.lpfnWndProc = coverProc;
        type.hInstance = GetModuleHandleW(nullptr);
        type.lpszClassName = L"RemoteApp.PrivacyScreen";
        RegisterClassExW(&type);
        // Transparent for the mouse only, so that the viewer's clicks reach the windows below.
        HWND window = CreateWindowExW(WS_EX_TOPMOST | WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
                                      type.lpszClassName, L"RemoteApp privacy screen", WS_POPUP, 0, 0, 0, 0, nullptr, nullptr,
                                      type.hInstance, nullptr);
        if (!window) return;
        DWORD affinity = 0;
        if (!SetLayeredWindowAttributes(window, 0, 255, LWA_ALPHA) || !SetWindowDisplayAffinity(window, kExcludeFromCapture) ||
            !GetWindowDisplayAffinity(window, &affinity) || affinity != kExcludeFromCapture || !SetTimer(window, kTick, 250, nullptr)) {
            DestroyWindow(window);
            return;
        }
        state.window = window;
        SetWindowLongPtrW(window, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(&state));
        state.fit();
        ShowWindow(window, SW_SHOWNOACTIVATE);
        UpdateWindow(window);
    }

    void runLock() {
        syncThreadInputDesktop();
        SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_TIME_CRITICAL);
        for (UINT key = 1; key < 255; ++key) heldBefore[key] = (GetAsyncKeyState(int(key)) & 0x8000) != 0;
        Hooks hooks;
        failed = !hooks.set();
        SetEvent(ready);
        if (failed) return;
        uint64_t renewed = awakeMs();
        while (MsgWaitForMultipleObjects(1, &stop, FALSE, 1000, QS_ALLINPUT) != WAIT_OBJECT_0) {
            MSG message;
            while (PeekMessageW(&message, nullptr, 0, 0, PM_REMOVE)) DispatchMessageW(&message);
            if (awakeMs() < renewed + 20000) continue;
            // Windows drops a hook without a word when it once answers late.
            renewed = awakeMs();
            hooks.set();
        }
    }
};

Curtain& curtain() {
    static Curtain instance;
    return instance;
}
} // namespace

bool supported() {
    static const bool cached = [] {
        using Version = LONG(WINAPI*)(OSVERSIONINFOW*);
        const auto ask = reinterpret_cast<Version>(reinterpret_cast<void*>(GetProcAddress(GetModuleHandleW(L"ntdll.dll"), "RtlGetVersion")));
        OSVERSIONINFOW info{sizeof(info)};
        return ask && ask(&info) == 0 && info.dwBuildNumber >= 19041;
    }();
    return cached;
}

Result turnOn(std::string* err) {
    if (!supported()) return Result::Unsupported;
    auto& c = curtain();
    std::lock_guard guard(c.mutex);
    c.heard = awakeMs();
    if (c.up) return Result::Ok;
    c.end();
    c.stop = CreateEventW(nullptr, TRUE, FALSE, nullptr);
    c.ready = CreateEventW(nullptr, FALSE, FALSE, nullptr);
    const char* part = "events";
    if (c.stop && c.ready) {
        part = "cover";
        c.cover = std::thread([&c] { c.runCover(); });
        WaitForSingleObject(c.ready, INFINITE);
        if (!c.failed) {
            part = "input lock";
            c.lock = std::thread([&c] { c.runLock(); });
            WaitForSingleObject(c.ready, INFINITE);
            if (!c.failed) {
                c.heard = awakeMs();
                return Result::Ok;
            }
        }
    }
    c.end();
    if (err) *err = std::string("The privacy screen could not start: ") + part;
    return Result::Failed;
}

void turnOff() {
    auto& c = curtain();
    std::lock_guard guard(c.mutex);
    c.end();
}

bool active() { return curtain().up; }

void keepUp() { curtain().heard = awakeMs(); }

bool coversShell() {
    static const bool cached = [] {
        HANDLE token = nullptr;
        DWORD value = 0, size = 0;
        if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token)) return false;
        const bool known = GetTokenInformation(token, TokenUIAccess, &value, sizeof(value), &size) != FALSE;
        CloseHandle(token);
        return known && value != 0;
    }();
    return cached;
}
} // namespace tv::privacy
