#pragma once
#include <windows.h>

namespace tv {
// Marks what this program types and clicks, so that the privacy screen lets it through and stops the rest.
// Windows keeps only 32 bits of it for the mouse.
inline constexpr ULONG_PTR kOwnInput = 0x41707055;

inline UINT sendOwnInput(UINT count, INPUT* events) {
    for (UINT i = 0; i < count; ++i) {
        if (events[i].type == INPUT_MOUSE) events[i].mi.dwExtraInfo = kOwnInput;
        else if (events[i].type == INPUT_KEYBOARD) events[i].ki.dwExtraInfo = kOwnInput;
    }
    return SendInput(count, events, sizeof(INPUT));
}
} // namespace tv
