#pragma once
#include "Json.h"
#include <cstddef>
#include <functional>
#include <string>
#include <string_view>

namespace tv::settings {

inline constexpr const char* kLocalKeyHeader = "X-RemoteApp-Local";
inline constexpr const wchar_t* kLocalKeyHeaderW = L"X-RemoteApp-Local";
inline constexpr size_t kLocalKeyBytes = 32;
inline constexpr size_t kLocalKeyHexLen = kLocalKeyBytes * 2;

bool isValidDeviceId(std::string_view id);
std::string loadOrCreateDeviceId();

// Thread-safe read of %LOCALAPPDATA%\RemoteApp\settings.json (returns {} on missing/corrupt).
JsonDoc read();
bool preserveServiceUser();
bool restoreServiceUserAccess();

// Thread-safe atomic read-modify-write of %LOCALAPPDATA%\RemoteApp\settings.json.
// Holds a process-wide mutex across read -> mutate -> atomic temp-file replace.
bool update(const std::function<void(MutJsonVal)>& mutate, std::string* err = nullptr);

std::string generateLocalKey();
bool isValidLocalKey(std::string_view key);
std::wstring defaultLocalKeyPath();
bool writeLocalKey(std::string_view key, const std::wstring& pathOverride = {}, std::string* err = nullptr);
std::string readLocalKey(const std::wstring& pathOverride = {});
void removeLocalKey(std::string_view expectedKey = {}, const std::wstring& pathOverride = {});
bool refreshLocalKeyAcl(const std::wstring& pathOverride = {}, bool onlyIfUserChanged = false);
// The JPEG the person chose for the privacy screen. Empty means the drawn one.
inline constexpr size_t kPrivacyPictureLimit = 8 * 1024 * 1024;
std::string readPrivacyPicture();
bool writePrivacyPicture(std::string_view jpeg, std::string* err = nullptr);
bool verifyLocalKeyAcl(const std::wstring& path, bool checkRead = true);

} // namespace tv::settings
