#pragma once
#include <string>

namespace tv::updater::detail {

std::wstring selfExecutablePath();
std::wstring selfExecutableDir();
std::string toLowerAscii(std::string s);
bool isValidSha256Hex(const std::string& s);
bool pathsEquivalent(const std::wstring& a, const std::wstring& b);
// Replaces destDir with the contents of the archive.
bool extractZipWithTar(const std::wstring& zipPath, const std::wstring& destDir, std::string& error,
                       unsigned long timeoutMs = 60000);

} // namespace tv::updater::detail
