#include "HostInternal.h"
#include "I18n.h"
#include "apps/AppWindows.h"
#include <algorithm>

namespace tv::host_detail {
namespace {
void replyPicture(Res& res, std::string data, const char* type, const char* cache) {
    if (data.empty()) return replyError(res, "No picture", 404);
    res.set_content(std::move(data), type);
    res.set_header("Cache-Control", cache);
}

// Waits for the window a freshly started application opens.
HWND waitForWindow(const std::vector<appwin::Window>& before, HWND frontBefore, const apps::App& app,
                   const std::atomic<bool>* stop) {
    const ULONGLONG started = GetTickCount64();
    for (;;) {
        Sleep(50);
        const ULONGLONG waited = GetTickCount64() - started;
        const auto now = appwin::list();
        for (const auto& window : now) {
            const bool known = std::any_of(before.begin(), before.end(), [&](const auto& old) { return old.handle == window.handle; });
            if (!known) return window.handle;
        }
        // Applications that run only once bring their existing window forward instead.
        if (waited > 2500) {
            for (const auto& window : now) {
                if (window.focused && (window.handle != frontBefore ||
                    CompareStringOrdinal(apps::nameOf(window.handle).c_str(), -1, app.name.c_str(), -1, TRUE) == CSTR_EQUAL))
                    return window.handle;
            }
        }
        if (waited > 10000 || (stop && stop->load(std::memory_order_relaxed))) return nullptr;
    }
}
} // namespace

void registerAppRoutes(http::Server& srv, HostState& state) {
    auto& catalog = state.catalog;
    if (!state.test) catalog.refresh();
    srv.Get("/api/apps", [&catalog](const Req&, Res& res) {
        const auto installed = catalog.list();
        auto doc = MutJsonDoc::object();
        doc.root().set("supported", true).set("thumbnails", true);
        auto windows = doc.root().addArr("windows");
        auto open = appwin::list();
        // A stable order, so that cards do not jump when another window comes forward.
        insertionSort(open.begin(), open.end(), [](const auto& a, const auto& b) { return a.handle < b.handle; });
        for (const auto& window : open) {
            std::wstring name = apps::nameOf(window.handle);
            const std::string appId = apps::appIdOf(window.handle, name, installed);
            for (const auto& app : installed) if (app.id == appId) name = app.name;
            if (name.empty()) name = window.title;
            windows.pushObj().set("id", appwin::idOf(window.handle))
                             .set("appId", appId)
                             .set("app", i18n::toUtf8(name))
                             .set("title", i18n::toUtf8(window.title))
                             .set("width", window.width)
                             .set("height", window.height)
                             .set("focused", window.focused);
        }
        auto list = doc.root().addArr("apps");
        for (const auto& app : installed) list.pushObj().set("id", app.id).set("name", i18n::toUtf8(app.name));
        reply(res, doc);
    });
    srv.Get("/api/apps/icon", [&catalog](const Req& r, Res& res) {
        const std::string id = r.get_param_value("id");
        if (HWND window = appwin::find(id))
            return replyPicture(res, apps::windowIconPng(window), "image/png", "private, max-age=60");
        for (const auto& app : catalog.list())
            if (app.id == id) return replyPicture(res, apps::appIconPng(app), "image/png", "private, max-age=86400");
        replyError(res, "No picture", 404);
    });
    srv.Get("/api/apps/thumb", [&state](const Req& r, Res& res) {
        const std::string id = r.get_param_value("id");
        if (HWND window = appwin::find(id))
            return replyPicture(res, apps::windowJpeg(window), "image/jpeg", "no-store");
        for (const auto& display : state.available())
            if (display.id == id) return replyPicture(res, apps::displayJpeg(display.bounds), "image/jpeg", "no-store");
        replyError(res, "No picture", 404);
    });
    srv.Post("/api/apps/launch", [&catalog](const Req& r, Res& res) {
        const auto body = parseBody(r.body);
        if (!body || !body.root().isObject()) return replyError(res, "Invalid JSON body", 400);
        const std::string id = body.root().str("id");
        const auto installed = catalog.list();
        const auto app = std::find_if(installed.begin(), installed.end(), [&](const auto& item) { return item.id == id; });
        if (app == installed.end()) return replyError(res, "Application not found", 404);
        const auto before = appwin::list();
        const HWND front = GetForegroundWindow();
        if (!apps::start(*app)) return replyError(res, "The application could not be started", 500);
        const HWND window = waitForWindow(before, front, *app, res.stopFlag);
        auto doc = MutJsonDoc::object();
        if (!window) {
            doc.root().set("error", "The application did not open a window").set("code", "launch-timeout");
            return reply(res, doc, 504);
        }
        doc.root().set("windowId", appwin::idOf(window));
        reply(res, doc);
    });
    srv.Post("/api/apps/close", [](const Req& r, Res& res) {
        const auto body = parseBody(r.body);
        if (!body || !body.root().isObject()) return replyError(res, "Invalid JSON body", 400);
        const HWND window = appwin::find(body.root().str("id"));
        if (!window) return replyError(res, "Window not found", 404);
        // The same request as the window's own close button; the application may still ask about unsaved work.
        if (!PostMessageW(window, WM_SYSCOMMAND, SC_CLOSE, 0)) return replyError(res, "The window could not be closed", 403);
        bool open = true;
        for (int i = 0; i < 30 && open; ++i) {
            Sleep(100);
            open = IsWindow(window) && IsWindowVisible(window);
        }
        auto doc = MutJsonDoc::object();
        doc.root().set("closed", !open);
        reply(res, doc);
    });
}
} // namespace tv::host_detail
