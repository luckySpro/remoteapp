#pragma once
#include "media/CaptureFit.h"
#include "media/Encoder.h"
#include <atomic>
#include <condition_variable>
#include <cstdint>
#include <functional>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <thread>

namespace tv {
struct StreamStats {
    std::mutex mutex;
    std::string backend;
    std::string capture;
    std::string colorConvert;
    std::string error;
    std::string errorCode;
    int frames = 0, targetBitrate = 0;
    std::atomic_int captureFps{60};
    std::atomic_uint64_t maxSize{0};
    std::atomic_bool showCursor{false};
    std::atomic_bool forceKeyFrame{false};
    std::atomic_int motionLimit{0};
    int maxBitrate = 0;
    int width = 0, height = 0;
    bool hdr = false;
    double seconds = 0;
};

class VideoPipeline {
public:
    using PacketCallback = std::function<void(const EncodedPacket& packet, uint32_t rtpTs90k)>;

    VideoPipeline(Display display,
                  std::shared_ptr<StreamStats> stats,
                  VideoCodec codec,
                  H264Profile h264Profile,
                  CaptureFitPolicy fitPolicy,
                  int initialBitrate,
                  PacketCallback onPacket,
                  std::function<void(RECT, bool)> onBoundsChanged = {},
                  std::function<void()> onFatalStop = {},
                  std::function<void(bool)> onCursorEmbedded = {},
                  std::function<void(const char*)> onCursorShape = {},
                  bool hdr = false,
                  bool paused = false, std::function<void(PixelSize)> onSize = {});
    ~VideoPipeline();
    void requestStop();

    void setTargetBitrate(int bps);
    int targetBitrate() const { return targetBitrate_.load(std::memory_order_relaxed); }
    // The new display starts with its own crop; sending resumes with its first frame.
    bool switchDisplay(Display nextDisplay, bool paused = false);
    // Part of the display to show, and whether to send at all. Applied before the next frame leaves.
    void setView(const RECT& crop, bool paused);

private:
    std::atomic_int targetBitrate_{4000000};
    std::mutex switchMutex_;
    std::condition_variable switchCv_;
    std::optional<Display> pendingDisplay_;
    bool pendingPaused_ = false;
    uint64_t switchSeq_ = 0;
    uint64_t applyingSeq_ = 0;
    uint64_t completedSeq_ = 0;
    uint64_t cancelledSeq_ = 0;
    bool switchOk_ = false;
    RECT viewCrop_{};
    bool viewPaused_ = false;
    bool workerExited_ = false;
    std::jthread worker_;
};
} // namespace tv
