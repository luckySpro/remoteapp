#pragma once

// Windows keeps the desktop icons, and opens most programs, on the primary display. While someone views the virtual
// display it takes that role; the display that had it before is remembered in the registry and gets it back.
namespace tv::primary {
// Makes the virtual display the primary one and brings the windows of the former primary display along.
bool giveToVirtual();
// Gives the role back, with the windows. Does nothing unless giveToVirtual() took it, also in an earlier run.
bool restore();
} // namespace tv::primary
