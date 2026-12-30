#pragma once
#include <string>

// The privacy screen: an opaque picture over every screen of this computer that the capture leaves out, together with
// a lock on the keyboard and mouse beside it. Both belong to this process, so Windows removes them when it ends.
namespace tv::privacy {
enum class Result { Ok, Unsupported, Failed };

// Windows 10 2004 is the first version that can keep a window out of the capture.
bool supported();
Result turnOn(std::string* err = nullptr);
void turnOff();
bool active();
// Whoever turned it on has to say so again and again. Ten seconds without a word, and it goes away by itself.
void keepUp();
// Whether it also lies above the start menu and notifications, which Windows only allows a service.
bool coversShell();
} // namespace tv::privacy
