#ifndef CAM05_PREPROCESS_HPP
#define CAM05_PREPROCESS_HPP

#include "registration.hpp"

#include <array>
#include <opencv2/core.hpp>
#include <vector>

namespace cam05 {

struct RegistrationInput {
    cv::Mat original;
    cv::Mat working;
    std::array<cv::Mat, 5> masks;
    std::array<cv::Mat, 4> transitions;
    std::array<std::vector<cv::Point2d>, 4> boundarySamples;
};

// The returned Mat may borrow frame bytes at original scale.
RegistrationInput prepareRegistration(const cam05_bgr_frame&, const Cancellation&);

struct SectorSamples {
    int sector;
    std::vector<cv::Point2d> points;
};

using BoundaryGroups = std::array<std::vector<SectorSamples>, 4>;

struct RingInspection {
    double radius;
    bool supported;
    std::vector<int> sectors;
    int sectorsVisible;
    std::vector<Point> originalPoints;
};

struct ArcInspection {
    const char* reason = nullptr;
    std::array<RingInspection, 4> rings;
    int supportedSectors = 0;
    int supportedBoundaries = 0;
    int maxSectorGap = 0;
    double axisRatio = 0;
    double tilt = 0;
    std::optional<double> residual;
    std::array<double, 4> colorSupport{};
    Point originalCenter{};
};

class RegistrationTrace {
public:
    virtual ~RegistrationTrace() = default;
    virtual void seeds(const std::vector<Matrix>&) = 0;
    virtual void gathered(const BoundaryGroups&) = 0;
    virtual void fitted(const std::optional<Matrix>&, const char* reason) = 0;
    virtual void inspected(const std::optional<ArcInspection>&, const char* reason) = 0;
    virtual void selected(const RegistrationResult&, const std::vector<ArcInspection>&) = 0;
};

RegistrationResult registerTarget(const RegistrationInput&, Size original, const Cancellation&,
                                  RegistrationTrace* trace = nullptr);

struct TailSeed {
    cv::Point2d center;
    double scale;
    double strength;
    std::optional<cv::Point2d> axis = std::nullopt;
    const char* source = "peak";
    double directionSupport = 0;
    double spineExtent = 0;
};

struct SeedDirection {
    cv::Point2d axis;
    double quality;
};

struct ShaftFragment {
    std::vector<cv::Point2d> points;
    double width;
    double contrast;
    cv::Vec3f color;
    double support;
};

struct ShaftTrack {
    std::vector<ShaftFragment> parts;
    cv::Point2d origin;
    cv::Point2d axis;
    std::array<cv::Point2d, 2> ends;
    double residual;
    double width;
    double contrast;
    cv::Vec3d color;
    double support;
    double length;
};

struct SeedRay {
    double rank;
    ShaftTrack track;
    cv::Point2d direction;
};

struct DirectedAxis {
    TailSeed seed;
    SeedRay ray;
    std::optional<cv::Point2d> visibleTip;
    std::vector<std::size_t> exclusiveParts;
    std::vector<std::size_t> ambiguousParts;
};

struct WorkingContact {
    std::array<cv::Point2d, 2> ends;
    std::optional<cv::Point2d> point;
    std::optional<Corridor> overlap;
    const char* reason;
};

struct NativeContactOption {
    cv::Point2d point;
    Corridor corners;
    double rank;
    const char* verdict;
    int pairedSections;
    int paperSections;
    double width;
    double widthChange = 0;
    double flankStep = 0;
    double inkChange = 0;
    std::optional<int> transition;
    const char* terminationEvidence = nullptr;
    double transitionStrength = 0;
    std::vector<Segment> edges;
    std::optional<Segment> centerline;
    bool atCrossing = false;
};

struct NativeContact {
    std::optional<std::size_t> best;
    const char* reason = "native_direction_unknown";
    std::vector<NativeContactOption> options;
    std::optional<cv::Point2d> oldPoint;
    std::optional<std::array<double, 12>> appearance;
};

class ContactTrace {
public:
    virtual ~ContactTrace() = default;
    virtual void object(const WorkingContact&) = 0;
    virtual void working(const std::vector<WorkingContact>&) = 0;
    virtual void lastBreak(const std::optional<NativeContactOption>&) = 0;
    virtual void native(const std::vector<NativeContact>&) = 0;
};

class DirectedTrace {
public:
    virtual ~DirectedTrace() = default;
    virtual void seeds(const char* stage, const std::vector<TailSeed>&) = 0;
    virtual void collar(const std::optional<TailSeed>&) = 0;
    virtual void spine(const TailSeed&) = 0;
    virtual void directions(const std::vector<SeedDirection>&) = 0;
    virtual void ray(const std::optional<SeedRay>&) = 0;
    virtual void axes(const std::vector<DirectedAxis>&) = 0;
};

// The tracks describe measured working-pixel support before contact localization.
std::vector<DirectedAxis> detectDirectedAxes(const cv::Mat& working, const Matrix& workToPaper,
                                            const Cancellation&, DirectedTrace* = nullptr);
std::vector<WorkingContact> detectWorkingContacts(const cv::Mat& working, const Matrix& workToPaper,
                                                  const std::vector<DirectedAxis>&, const Cancellation&,
                                                  ContactTrace* = nullptr);
std::vector<NativeContact> localizeNativeContacts(const cv::Mat& original, const RegisteredTarget&, Size work,
                                                 const std::vector<DirectedAxis>&,
                                                 const std::vector<WorkingContact>&, const Cancellation&,
                                                 ContactTrace* = nullptr);
std::vector<Candidate> originalCandidates(const RegisteredTarget&, Size original, Size work,
                                        const std::vector<DirectedAxis>&, const std::vector<WorkingContact>&,
                                        const std::vector<NativeContact>&);

struct RidgeSeed {
    cv::Point2d outer;
    cv::Point2d inner;
    double width;
    bool tip;
};

struct RidgeTrack {
    double merit;
    cv::Point2d end;
    cv::Point2d border;
    double width;
    cv::Point2d axis;
};

struct RidgeCap {
    double rank;
    cv::Point2d point;
    cv::Point2d direction;
    double diameter;
    cv::Point2d outer;
};

class RidgeTrace {
public:
    virtual ~RidgeTrace() = default;
    virtual void paired(const std::vector<RidgeSeed>&) = 0;
    virtual void maps(const std::vector<double>& rings, const std::vector<double>& evidence,
                      const std::vector<float>& dark) = 0;
    virtual void tracks(const std::vector<RidgeTrack>&) = 0;
    virtual void capPacket(const std::vector<float>& gray, const std::vector<int32_t>& xy,
                           cv::Point2d direction, double flank, const std::vector<float>& merits,
                           const std::vector<int>& selected) = 0;
    virtual void caps(const std::vector<RidgeCap>&) = 0;
    virtual void reconciled(const std::vector<Candidate>&) = 0;
};

std::vector<RidgeSeed> pairedAxes(const cv::Mat& gray, const RegisteredTarget&, Size work, const Cancellation&);
std::vector<Candidate> reviewRidge(const cv::Mat& original, const cv::Mat& gray, const RegisteredTarget&, Size work,
                                  const std::vector<RidgeSeed>&, const Cancellation&, RidgeTrace* = nullptr);

}  // namespace cam05

#endif
