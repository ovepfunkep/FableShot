#ifndef CAM05_REGISTRATION_HPP
#define CAM05_REGISTRATION_HPP

#include "cam05_core_v1.h"
#include "cancellation.hpp"
#include "numeric.hpp"

namespace cam05 {

struct RegisteredTarget {
    Matrix workToPaper;
    Matrix paperToWork;
    Matrix originalToPaper;
    double uncertainty;
};

struct RegistrationResult {
    std::optional<RegisteredTarget> target;
    const char* reason = nullptr;
};

struct Candidate {
    Segment axis;
    std::vector<Segment> edges;
    const char* state;
    std::optional<Point> contact;
    std::optional<Corridor> region;
    std::optional<Point> paper;
    std::optional<double> uncertainty;
    std::optional<int> score;
    std::optional<std::array<int, 2>> range;
    const char* scoreBasis = nullptr;
};

struct FrameAnalysis {
    RegistrationResult registration;
    const char* mode = nullptr;
    std::vector<Candidate> candidates;
    double registrationMs = 0;
    double axesMs = 0;
    double contactsMs = 0;
};

FrameAnalysis runFrameAnalysis(const cam05_bgr_frame&, const Cancellation&);

}  // namespace cam05

#endif
