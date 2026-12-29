#include "InstalledApps.h"
#include "AppWindows.h"
#include "I18n.h"
#include "SmallContainers.h"
#include "transfer/TransferInternal.h"
#include <appmodel.h>
#include <objbase.h>
#include <shellapi.h>
#include <shlobj.h>
#include <shobjidl.h>
#include <wincodec.h>
#include <wrl/client.h>
#include <algorithm>
#include <atomic>
#include <chrono>
#include <memory>
#include <cwctype>

namespace tv::apps {
namespace {
using Microsoft::WRL::ComPtr;

struct Com {
    HRESULT hr = CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE);
    ~Com() { if (SUCCEEDED(hr)) CoUninitialize(); }
};

bool sameText(const std::wstring& a, const std::wstring& b) {
    return CompareStringOrdinal(a.c_str(), -1, b.c_str(), -1, TRUE) == CSTR_EQUAL;
}

bool contains(const std::wstring& text, const wchar_t* part) {
    return FindStringOrdinal(FIND_FROMSTART, text.c_str(), -1, part, -1, TRUE) >= 0;
}

bool isDocumentOrRemover(const std::wstring& id, const std::wstring& name) {
    if (contains(id, L"://") || contains(id, L"unins")) return true;
    for (const wchar_t* word : {L"uninstall", L"\u5378\u8F7D", L"\u89E3\u9664\u5B89\u88DD", L"\u30A2\u30F3\u30A4\u30F3\u30B9\u30C8\u30FC\u30EB"})
        if (contains(name, word)) return true;
    for (const wchar_t* ending : {L".txt", L".chm", L".htm", L".html", L".pdf", L".url", L".rtf"}) {
        const size_t size = wcslen(ending);
        if (id.size() > size && sameText(id.substr(id.size() - size), ending)) return true;
    }
    return false;
}

bool displayName(IShellItem* item, SIGDN kind, std::wstring& out) {
    PWSTR text = nullptr;
    if (FAILED(item->GetDisplayName(kind, &text)) || !text) return false;
    out = text;
    CoTaskMemFree(text);
    return !out.empty();
}

std::vector<App> readStartMenu() {
    std::vector<App> out;
    Com com;
    transfer_detail::SessionUserImpersonation user;
    if (!user.ok) return out;
    ComPtr<IShellItem> folder;
    ComPtr<IEnumShellItems> items;
    if (FAILED(SHGetKnownFolderItem(FOLDERID_AppsFolder, KF_FLAG_DEFAULT, nullptr, IID_PPV_ARGS(&folder))) ||
        FAILED(folder->BindToHandler(nullptr, BHID_EnumItems, IID_PPV_ARGS(&items)))) return out;
    ComPtr<IShellItem> item;
    while (out.size() < 1000 && items->Next(1, item.ReleaseAndGetAddressOf(), nullptr) == S_OK) {
        std::wstring id, name;
        if (!displayName(item.Get(), SIGDN_PARENTRELATIVEPARSING, id) ||
            !displayName(item.Get(), SIGDN_NORMALDISPLAY, name) || isDocumentOrRemover(id, name)) continue;
        out.push_back({"app:" + i18n::toUtf8(id), std::move(name)});
    }
    insertionSort(out.begin(), out.end(), [](const App& a, const App& b) {
        return CompareStringEx(LOCALE_NAME_USER_DEFAULT, LINGUISTIC_IGNORECASE, a.name.c_str(), -1,
                               b.name.c_str(), -1, nullptr, nullptr, 0) == CSTR_LESS_THAN;
    });
    return out;
}

std::wstring programPath(DWORD pid) {
    std::wstring path;
    HANDLE process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
    if (!process) return path;
    path.resize(1024);
    DWORD size = static_cast<DWORD>(path.size());
    path.resize(QueryFullProcessImageNameW(process, 0, path.data(), &size) ? size : 0);
    CloseHandle(process);
    return path;
}

std::wstring describe(const std::wstring& path) {
    DWORD ignored = 0;
    const DWORD size = GetFileVersionInfoSizeW(path.c_str(), &ignored);
    if (size) {
        std::vector<BYTE> data(size);
        struct Language { WORD language, codepage; } *languages = nullptr;
        UINT bytes = 0;
        if (GetFileVersionInfoW(path.c_str(), 0, size, data.data()) &&
            VerQueryValueW(data.data(), L"\\VarFileInfo\\Translation", reinterpret_cast<void**>(&languages), &bytes) &&
            bytes >= sizeof(Language)) {
            wchar_t key[64]{};
            swprintf_s(key, L"\\StringFileInfo\\%04x%04x\\FileDescription", languages->language, languages->codepage);
            wchar_t* text = nullptr;
            if (VerQueryValueW(data.data(), key, reinterpret_cast<void**>(&text), &bytes) && text && bytes > 1 && *text)
                return text;
        }
    }
    const size_t slash = path.find_last_of(L'\\');
    std::wstring stem = slash == std::wstring::npos ? path : path.substr(slash + 1);
    const size_t dot = stem.find_last_of(L'.');
    return dot == std::wstring::npos ? stem : stem.substr(0, dot);
}

std::string encode(IWICImagingFactory* factory, IWICBitmapSource* source, REFGUID container, REFWICPixelFormatGUID format) {
    ComPtr<IWICBitmapSource> converted;
    ComPtr<IStream> stream;
    ComPtr<IWICBitmapEncoder> encoder;
    ComPtr<IWICBitmapFrameEncode> frame;
    UINT width = 0, height = 0;
    WICPixelFormatGUID wanted = format;
    if (FAILED(WICConvertBitmapSource(format, source, &converted)) ||
        FAILED(converted->GetSize(&width, &height)) ||
        FAILED(CreateStreamOnHGlobal(nullptr, TRUE, &stream)) ||
        FAILED(factory->CreateEncoder(container, nullptr, &encoder)) ||
        FAILED(encoder->Initialize(stream.Get(), WICBitmapEncoderNoCache)) ||
        FAILED(encoder->CreateNewFrame(&frame, nullptr)) ||
        FAILED(frame->Initialize(nullptr)) ||
        FAILED(frame->SetSize(width, height)) ||
        FAILED(frame->SetPixelFormat(&wanted)) || !IsEqualGUID(wanted, format) ||
        FAILED(frame->WriteSource(converted.Get(), nullptr)) ||
        FAILED(frame->Commit()) || FAILED(encoder->Commit())) return {};
    STATSTG stat{};
    LARGE_INTEGER start{};
    if (FAILED(stream->Stat(&stat, STATFLAG_NONAME)) || stat.cbSize.QuadPart > (16u << 20) ||
        FAILED(stream->Seek(start, STREAM_SEEK_SET, nullptr))) return {};
    std::string out(static_cast<size_t>(stat.cbSize.QuadPart), '\0');
    ULONG read = 0;
    if (FAILED(stream->Read(out.data(), static_cast<ULONG>(out.size()), &read))) return {};
    out.resize(read);
    return out;
}

ComPtr<IWICImagingFactory> imaging() {
    ComPtr<IWICImagingFactory> factory;
    CoCreateInstance(CLSID_WICImagingFactory, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&factory));
    return factory;
}

std::string bitmapJpeg(HBITMAP bitmap) {
    auto factory = imaging();
    ComPtr<IWICBitmap> source;
    if (!factory || FAILED(factory->CreateBitmapFromHBITMAP(bitmap, nullptr, WICBitmapIgnoreAlpha, &source))) return {};
    return encode(factory.Get(), source.Get(), GUID_ContainerFormatJpeg, GUID_WICPixelFormat24bppBGR);
}

std::string iconPng(HICON icon) {
    auto factory = imaging();
    ComPtr<IWICBitmap> source;
    if (!factory || FAILED(factory->CreateBitmapFromHICON(icon, &source))) return {};
    return encode(factory.Get(), source.Get(), GUID_ContainerFormatPng, GUID_WICPixelFormat32bppBGRA);
}

// Draws the wanted part of a picture at most 480 pixels wide and returns it as a JPEG.
template <class Draw>
std::string thumbnail(SIZE full, const RECT& part, Draw draw) {
    const int width = part.right - part.left, height = part.bottom - part.top;
    if (width < 2 || height < 2 || full.cx < 2 || full.cy < 2) return {};
    const int outW = std::min(480, width);
    const int outH = std::max(1, MulDiv(height, outW, width));
    std::string out;
    HDC screen = GetDC(nullptr);
    HDC from = CreateCompatibleDC(screen), to = CreateCompatibleDC(screen);
    HBITMAP picture = CreateCompatibleBitmap(screen, full.cx, full.cy);
    HBITMAP scaled = CreateCompatibleBitmap(screen, outW, outH);
    if (screen && from && to && picture && scaled) {
        HGDIOBJ oldPicture = SelectObject(from, picture), oldSmall = SelectObject(to, scaled);
        bool ok = draw(from, screen);
        if (ok) {
            SetStretchBltMode(to, HALFTONE);
            SetBrushOrgEx(to, 0, 0, nullptr);
            ok = StretchBlt(to, 0, 0, outW, outH, from, part.left, part.top, width, height, SRCCOPY) != FALSE;
        }
        SelectObject(from, oldPicture);
        SelectObject(to, oldSmall);
        if (ok) out = bitmapJpeg(scaled);
    }
    if (scaled) DeleteObject(scaled);
    if (picture) DeleteObject(picture);
    if (to) DeleteDC(to);
    if (from) DeleteDC(from);
    if (screen) ReleaseDC(nullptr, screen);
    return out;
}
} // namespace

Catalog::~Catalog() { if (worker_.joinable()) worker_.join(); }

void Catalog::refresh() {
    std::lock_guard lock(mutex_);
    if (reading_ || (!apps_.empty() && GetTickCount64() - readAt_ < 60000)) return;
    if (worker_.joinable()) worker_.join();
    reading_ = true;
    worker_ = std::thread([this] {
        auto apps = readStartMenu();
        std::lock_guard done(mutex_);
        if (!apps.empty()) apps_ = std::move(apps);
        readAt_ = GetTickCount64();
        reading_ = false;
        ready_.notify_all();
    });
}

std::vector<App> Catalog::list() {
    refresh();
    std::unique_lock lock(mutex_);
    ready_.wait_for(lock, std::chrono::seconds(4), [&] { return !apps_.empty() || !reading_; });
    return apps_;
}

std::wstring nameOf(HWND window) {
    static std::mutex mutex;
    static FlatMap<std::wstring, std::wstring> names;
    const std::wstring path = programPath(appwin::processOf(window));
    if (path.empty()) return {};
    std::lock_guard lock(mutex);
    if (auto it = names.find(path); it != names.end()) return it->second;
    if (names.size() > 200) names.clear();
    return names[path] = describe(path);
}

std::string appIdOf(HWND window, const std::wstring& name, const std::vector<App>& apps) {
    if (HANDLE process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, appwin::processOf(window))) {
        wchar_t model[256]{};
        UINT32 size = ARRAYSIZE(model);
        const LONG result = GetApplicationUserModelId(process, &size, model);
        CloseHandle(process);
        if (result == ERROR_SUCCESS) {
            const std::string id = "app:" + i18n::toUtf8(model);
            for (const auto& app : apps) if (app.id == id) return id;
        }
    }
    for (const auto& app : apps) if (!name.empty() && sameText(app.name, name)) return app.id;
    return appwin::idOf(window);
}

bool start(const App& app) {
    const std::wstring target = L"shell:AppsFolder\\" + i18n::toWide(std::string_view(app.id).substr(4));
    bool system = false;
    if (!transfer_detail::isLocalSystemProcess(system, nullptr)) return false;
    if (system) {
        // The service must never lend its own rights to an application.
        HANDLE user = transfer_detail::querySessionUserToken();
        if (!user) return false;
        wchar_t windows[MAX_PATH]{};
        GetWindowsDirectoryW(windows, ARRAYSIZE(windows));
        const std::wstring explorer = std::wstring(windows) + L"\\explorer.exe";
        std::wstring command = L"\"" + explorer + L"\" \"" + target + L"\"";
        wchar_t desktop[] = L"winsta0\\default";
        STARTUPINFOW startup{sizeof(startup)};
        startup.lpDesktop = desktop;
        PROCESS_INFORMATION process{};
        const BOOL ok = CreateProcessAsUserW(user, explorer.c_str(), command.data(), nullptr, nullptr, FALSE, 0,
                                             nullptr, nullptr, &startup, &process);
        CloseHandle(user);
        if (!ok) return false;
        CloseHandle(process.hThread);
        CloseHandle(process.hProcess);
        return true;
    }
    Com com;
    SHELLEXECUTEINFOW info{sizeof(info)};
    info.fMask = SEE_MASK_FLAG_NO_UI | SEE_MASK_NOASYNC;
    info.lpFile = target.c_str();
    info.nShow = SW_SHOWNORMAL;
    return ShellExecuteExW(&info) != FALSE;
}

std::string appIconPng(const App& app) {
    Com com;
    transfer_detail::SessionUserImpersonation user;
    if (!user.ok) return {};
    const std::wstring path = L"shell:AppsFolder\\" + i18n::toWide(std::string_view(app.id).substr(4));
    ComPtr<IShellItemImageFactory> images;
    HBITMAP bitmap = nullptr;
    if (FAILED(SHCreateItemFromParsingName(path.c_str(), nullptr, IID_PPV_ARGS(&images))) ||
        FAILED(images->GetImage({96, 96}, SIIGBF_ICONONLY | SIIGBF_BIGGERSIZEOK, &bitmap)) || !bitmap) return {};
    std::string out;
    auto factory = imaging();
    ComPtr<IWICBitmap> source;
    if (factory && SUCCEEDED(factory->CreateBitmapFromHBITMAP(bitmap, nullptr, WICBitmapUsePremultipliedAlpha, &source)))
        out = encode(factory.Get(), source.Get(), GUID_ContainerFormatPng, GUID_WICPixelFormat32bppBGRA);
    DeleteObject(bitmap);
    return out;
}

std::string windowIconPng(HWND window) {
    Com com;
    DWORD_PTR sent = 0;
    SendMessageTimeoutW(window, WM_GETICON, ICON_BIG, 0, SMTO_ABORTIFHUNG | SMTO_BLOCK, 100, &sent);
    HICON icon = reinterpret_cast<HICON>(sent);
    if (!icon) icon = reinterpret_cast<HICON>(GetClassLongPtrW(window, GCLP_HICON));
    if (icon) return iconPng(icon); // owned by the application
    const std::wstring path = programPath(appwin::processOf(window));
    SHFILEINFOW info{};
    if (path.empty() || !SHGetFileInfoW(path.c_str(), 0, &info, sizeof(info), SHGFI_ICON | SHGFI_LARGEICON) || !info.hIcon)
        return {};
    std::string out = iconPng(info.hIcon);
    DestroyIcon(info.hIcon);
    return out;
}

namespace {
std::string drawWindow(HWND window) {
    RECT whole{}, frame{};
    if (IsHungAppWindow(window) || !appwin::frameOf(window, frame) || !GetWindowRect(window, &whole)) return {};
    const SIZE full{whole.right - whole.left, whole.bottom - whole.top};
    RECT part{}, bounds{0, 0, full.cx, full.cy};
    OffsetRect(&frame, -whole.left, -whole.top);
    if (!IntersectRect(&part, &frame, &bounds)) return {};
    Com com;
    return thumbnail(full, part, [&](HDC target, HDC) {
        return PrintWindow(window, target, PW_RENDERFULLCONTENT) != FALSE;
    });
}
} // namespace

std::string windowJpeg(HWND window) {
    // The application itself paints the picture, so one that is stuck would keep us waiting forever.
    struct Job { std::mutex mutex; std::condition_variable done; std::string picture; bool finished = false; };
    static std::atomic_int running{0};
    if (running.fetch_add(1) >= 4) {
        running.fetch_sub(1);
        return {};
    }
    auto job = std::make_shared<Job>();
    std::thread([job, window] {
        std::string picture = drawWindow(window);
        {
            std::lock_guard lock(job->mutex);
            job->picture = std::move(picture);
            job->finished = true;
        }
        running.fetch_sub(1);
        job->done.notify_all();
    }).detach();
    std::unique_lock lock(job->mutex);
    job->done.wait_for(lock, std::chrono::milliseconds(1500), [&] { return job->finished; });
    return std::move(job->picture);
}

std::string displayJpeg(const RECT& bounds) {
    const SIZE full{bounds.right - bounds.left, bounds.bottom - bounds.top};
    Com com;
    return thumbnail(full, {0, 0, full.cx, full.cy}, [&](HDC target, HDC screen) {
        return BitBlt(target, 0, 0, full.cx, full.cy, screen, bounds.left, bounds.top, SRCCOPY) != FALSE;
    });
}
} // namespace tv::apps
