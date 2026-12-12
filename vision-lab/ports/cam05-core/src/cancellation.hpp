#ifndef CAM05_CANCELLATION_HPP
#define CAM05_CANCELLATION_HPP

#include <atomic>

namespace cam05 {

struct Cancelled {};

class Cancellation {
public:
    void cancel() noexcept { cancelled.store(true, std::memory_order_relaxed); }

    bool requested() const noexcept { return cancelled.load(std::memory_order_relaxed); }

    void check() const {
        if (requested()) {
            throw Cancelled{};
        }
    }

private:
    std::atomic<bool> cancelled{false};
};

}  // namespace cam05

#endif
