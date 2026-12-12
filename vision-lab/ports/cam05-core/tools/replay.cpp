#include "cam05_core_v1.h"
#include "input.hpp"
#include "kernels.hpp"
#ifdef CAM05_WITH_OPENCV
#include "preprocess.hpp"
#include <opencv2/core/ocl.hpp>
#include <opencv2/imgproc.hpp>
#endif

#include <charconv>
#include <filesystem>
#include <fstream>
#include <iomanip>
#include <iostream>
#include <limits>
#include <locale>
#include <map>
#include <memory>
#include <stdexcept>
#include <string_view>

namespace {

namespace fs = std::filesystem;

// All packets are local, little-endian, with no padding between fields.
template<typename T>
void readElements(std::istream& input, T* data, std::size_t count) {
    if (count != 0 && !input.read(reinterpret_cast<char*>(data), count * sizeof(T))) {
        throw std::runtime_error("truncated input");
    }
}

template<typename T>
T read(std::istream& input) {
    T value;
    readElements(input, &value, 1);
    return value;
}

template<typename T>
std::vector<T> readVector(std::istream& input, std::size_t count) {
    std::vector<T> values(count);
    readElements(input, values.data(), count);
    return values;
}

void expectEof(std::istream& input) {
    if (input.peek() != std::char_traits<char>::eof() || input.bad()) {
        throw std::runtime_error("unexpected trailing data");
    }
}

template<typename T>
void writeElements(std::ostream& output, const T* data, std::size_t size) {
    if (size != 0 && !output.write(reinterpret_cast<const char*>(data), size * sizeof(T))) {
        throw std::runtime_error("failed to write output");
    }
}

uint32_t parseDimension(std::string_view text) {
    uint32_t value = 0;
    const auto parsed = std::from_chars(text.data(), text.data() + text.size(), value);
    if (parsed.ec != std::errc{} || parsed.ptr != text.data() + text.size()) {
        throw std::runtime_error("invalid frame dimension or stride");
    }
    return value;
}

cam05::Size readKernelSize(std::istream& input) {
    const auto width = read<int32_t>(input);
    const auto height = read<int32_t>(input);
    if (width <= 0 || height <= 0 || width > static_cast<int>(cam05::maxSide) ||
        height > static_cast<int>(cam05::maxSide) ||
        static_cast<uint64_t>(width) * height > cam05::maxPixels) {
        throw std::runtime_error("sample raster outside limits");
    }
    return {width, height};
}

cam05::Point readPoint(std::istream& input) {
    return {read<double>(input), read<double>(input)};
}

void kernelReplay(std::string_view stage, const fs::path& packet, const fs::path& result) {
    std::ifstream input(packet, std::ios::binary);
    if (!input) {
        throw std::runtime_error("cannot open sample packet");
    }
    std::ofstream output(result, std::ios::binary);
    if (!output) {
        throw std::runtime_error("cannot open sample result");
    }
    const cam05::Cancellation cancellation;
    if (stage == "cap-order") {
        const auto count = read<int32_t>(input);
        if (count < 0 || static_cast<uint32_t>(count) > cam05::maxPixels) {
            throw std::runtime_error("invalid cap score count");
        }
        const auto scores = readVector<float>(input, count);
        expectEof(input);
        const auto indices = cam05::topCapIndices(scores, cancellation);
        writeElements(output, indices.data(), indices.size());
    } else if (stage == "strip") {
        const auto rows = read<int32_t>(input);
        const auto width = read<int32_t>(input);
        const auto first = read<int32_t>(input);
        const auto count = read<int32_t>(input);
        const auto nr = read<int32_t>(input);
        if (rows < 0 || width <= 0 || static_cast<uint64_t>(rows) * width > cam05::maxPixels ||
            nr < 0 || nr > static_cast<int>(cam05::maxSide)) {
            throw std::runtime_error("strip sample outside limits");
        }
        const auto lab = readVector<float>(input, 3 * static_cast<std::size_t>(rows) * width);
        const auto radii = readVector<int>(input, nr);
        expectEof(input);
        const auto strip = cam05::stripResponse(lab, rows, width, first, count, radii, cancellation);
        writeElements(output, strip.strength.data(), strip.strength.size());
        writeElements(output, strip.chosenRadius.data(), strip.chosenRadius.size());
    } else if (stage == "track" || stage == "caps") {
        const auto image = readKernelSize(input);
        const auto pixels = static_cast<std::size_t>(image.width) * image.height;
        const auto count = read<int32_t>(input);
        if (count < 0 || static_cast<std::size_t>(count) > pixels) {
            throw std::runtime_error("invalid sample point count");
        }
        const auto gray = readVector<float>(input, pixels);
        if (stage == "track") {
            const auto rings = readVector<double>(input, pixels);
            const auto evidence = readVector<double>(input, pixels);
            const auto xy = readVector<double>(input, 2 * static_cast<std::size_t>(count));
            const auto origin = readPoint(input);
            const auto direction = readPoint(input);
            const auto diameter = read<double>(input);
            const auto radius = read<double>(input);
            const auto center = readPoint(input);
            expectEof(input);
            const auto track = cam05::trackResponse(gray, rings, evidence, xy, image, origin, direction,
                                                    diameter, radius, center, cancellation);
            const auto hits = static_cast<int32_t>(track.indices.size());
            writeElements(output, &hits, 1);
            writeElements(output, track.indices.data(), track.indices.size());
            writeElements(output, track.merits.data(), track.merits.size());
        } else {
            const auto dark = readVector<float>(input, pixels);
            const auto xy = readVector<int32_t>(input, 2 * static_cast<std::size_t>(count));
            const auto direction = readPoint(input);
            const auto flank = read<double>(input);
            expectEof(input);
            const auto scores = cam05::capResponse(gray, dark, xy, image, direction, flank, cancellation);
            writeElements(output, scores.data(), scores.size());
        }
    } else {
        throw std::runtime_error("expected strip, track or caps");
    }
    output.close();
    if (!output) {
        throw std::runtime_error("failed to close sample output");
    }
}

#ifdef CAM05_WITH_OPENCV
template<typename T>
void writeJson(std::ostream& out, const T& value) {
    out << value;
}

void writeJson(std::ostream& out, const char* reason) {
    if (reason) {
        out << '"' << reason << '"';
    } else {
        out << "null";
    }
}

void writeJson(std::ostream& out, const cam05::Point& point) {
    out << '[' << point.x << ',' << point.y << ']';
}

void writeJson(std::ostream& out, const cv::Point2d& point) {
    // Gather traces contain the original integer working pixel centers.
    out << '[' << static_cast<int>(point.x) << ',' << static_cast<int>(point.y) << ']';
}

void writeJson(std::ostream& out, const cam05::ArcInspection& details);

template<typename Range>
void writeArray(std::ostream& out, const Range& values) {
    out << '[';
    const char* separator = "";
    for (const auto& value : values) {
        out << separator;
        writeJson(out, value);
        separator = ",";
    }
    out << ']';
}

void writeJson(std::ostream& out, const cam05::ArcInspection& details) {
    out << "{\"reason\":";
    writeJson(out, details.reason);
    out << ",\"rings\":[";
    const char* separator = "";
    for (const auto& ring : details.rings) {
        out << separator << "{\"radius\":" << ring.radius << ",\"supported\":" << ring.supported
            << ",\"sectors\":";
        writeArray(out, ring.sectors);
        out << ",\"sectors_visible\":" << ring.sectorsVisible << ",\"sector_count\":24"
            << ",\"points_original_px\":";
        writeArray(out, ring.originalPoints);
        out << '}';
        separator = ",";
    }
    out << "],\"supported_sectors\":" << details.supportedSectors
        << ",\"supported_boundaries\":" << details.supportedBoundaries
        << ",\"max_sector_gap\":" << details.maxSectorGap << ",\"axis_ratio\":" << details.axisRatio
        << ",\"perspective_denominator_delta\":" << details.tilt << ",\"radial_disagreement_normalized\":";
    if (details.residual) {
        out << *details.residual;
    } else {
        out << "null";
    }
    out << ",\"color_support\":";
    writeArray(out, details.colorSupport);
    out << ",\"center_original_px\":";
    writeJson(out, details.originalCenter);
    out << '}';
}

class JsonRegistrationTrace final : public cam05::RegistrationTrace {
public:
    explicit JsonRegistrationTrace(const fs::path& file) : out(file, std::ios::binary) {
        out.imbue(std::locale::classic());
        out << std::setprecision(17) << std::boolalpha << std::showpoint;
    }

    void seeds(const std::vector<cam05::Matrix>& seeds) override {
        begin("seed_models");
        out << '[';
        const char* separator = "";
        for (const auto& seed : seeds) {
            out << separator;
            writeArray(out, seed);
            separator = ",";
        }
        out << ']';
        end();
    }

    void gathered(const cam05::BoundaryGroups& groups) override {
        begin("gather");
        out << '[';
        const char* ringSeparator = "";
        for (const auto& ring : groups) {
            out << ringSeparator << '[';
            const char* sectorSeparator = "";
            for (const auto& sector : ring) {
                out << sectorSeparator << '[' << sector.sector << ',';
                writeArray(out, sector.points);
                out << ']';
                sectorSeparator = ",";
            }
            out << ']';
            ringSeparator = ",";
        }
        out << ']';
        end();
    }

    void fitted(const std::optional<cam05::Matrix>& matrix, const char* reason) override {
        begin("fit", reason);
        if (matrix) {
            writeArray(out, *matrix);
        } else {
            out << "null";
        }
        end();
    }

    void inspected(const std::optional<cam05::ArcInspection>& details, const char* reason) override {
        begin("inspect", reason);
        if (details) {
            writeJson(out, *details);
        } else {
            out << "null";
        }
        end();
    }

    void selected(const cam05::RegistrationResult& result,
                  const std::vector<cam05::ArcInspection>& hypotheses) override {
        begin("calibrate");
        out << "{\"status\":\"" << (result.target ? "calibrated" : "rejected") << "\",\"reason\":";
        writeJson(out, result.reason);
        out << ",\"hypotheses\":";
        writeArray(out, hypotheses);
        if (const auto& target = result.target) {
            out << ",\"work_to_normalized\":";
            writeArray(out, target->workToPaper);
            out << ",\"normalized_to_work\":";
            writeArray(out, target->paperToWork);
            out << ",\"original_to_normalized\":";
            writeArray(out, target->originalToPaper);
            out << ",\"quality\":\"supported_arc_geometry\",\"scoring_eligible\":true"
                << ",\"uncertainty_normalized\":" << target->uncertainty;
        }
        out << '}';
        end();
    }

    void close() {
        out.close();
        if (!out) {
            throw std::runtime_error("failed to write registration trace");
        }
    }

private:
    void begin(std::string_view stage, const char* failure = nullptr) {
        out << "{\"stage\":\"" << stage << "\",\"call\":" << ++calls[stage];
        if (failure) {
            out << ",\"failure\":";
            writeJson(out, failure);
        }
        out << ",\"value\":";
    }

    void end() { out << "}\n"; }

    std::ofstream out;
    std::map<std::string_view, int> calls;
};

void writeDirectedPoint(std::ostream& out, const cv::Point2d& point) {
    out << '[' << point.x << ',' << point.y << ']';
}

void writeDirectedPoints(std::ostream& out, const std::vector<cv::Point2d>& points) {
    out << '[';
    const char* separator = "";
    for (const auto& point : points) {
        out << separator;
        writeDirectedPoint(out, point);
        separator = ",";
    }
    out << ']';
}

void writeJson(std::ostream& out, const cam05::TailSeed& seed) {
    out << "{\"center\":";
    writeDirectedPoint(out, seed.center);
    out << ",\"scale\":" << seed.scale << ",\"strength\":" << seed.strength << ",\"axis\":";
    if (seed.axis) {
        writeDirectedPoint(out, *seed.axis);
    } else {
        out << "null";
    }
    out << ",\"source\":";
    writeJson(out, seed.source);
    out << ",\"direction_support\":" << seed.directionSupport << ",\"spine_extent\":" << seed.spineExtent << '}';
}

void writeJson(std::ostream& out, const cam05::ShaftTrack& track) {
    out << "{\"parts\":[";
    const char* separator = "";
    for (const auto& part : track.parts) {
        out << separator << "{\"points\":";
        writeDirectedPoints(out, part.points);
        out << ",\"width\":" << part.width << ",\"contrast\":" << part.contrast << ",\"color\":";
        writeArray(out, part.color.val);
        out << ",\"support\":" << part.support << '}';
        separator = ",";
    }
    out << "],\"origin\":";
    writeDirectedPoint(out, track.origin);
    out << ",\"axis\":";
    writeDirectedPoint(out, track.axis);
    out << ",\"ends\":[";
    writeDirectedPoint(out, track.ends[0]);
    out << ',';
    writeDirectedPoint(out, track.ends[1]);
    out << "],\"residual\":" << track.residual << ",\"width\":" << track.width
        << ",\"contrast\":" << track.contrast << ",\"color\":";
    writeArray(out, track.color.val);
    out << ",\"support\":" << track.support << ",\"length\":" << track.length << '}';
}

void writeJson(std::ostream& out, const cam05::SeedRay& ray) {
    out << '[' << ray.rank << ',';
    writeJson(out, ray.track);
    out << ',';
    writeDirectedPoint(out, ray.direction);
    out << ']';
}

void writeJson(std::ostream& out, const cam05::SeedDirection& direction) {
    out << '[';
    writeDirectedPoint(out, direction.axis);
    out << ',' << direction.quality << ']';
}

void writeJson(std::ostream& out, const cam05::DirectedAxis& axis) {
    out << "{\"seed\":";
    writeJson(out, axis.seed);
    out << ",\"ray\":";
    writeJson(out, axis.ray);
    out << ",\"tip\":";
    if (axis.visibleTip) {
        writeDirectedPoint(out, *axis.visibleTip);
    } else {
        out << "null";
    }
    out << ",\"exclusive\":";
    writeArray(out, axis.exclusiveParts);
    out << ",\"ambiguous\":";
    writeArray(out, axis.ambiguousParts);
    out << '}';
}

void writePixel(std::ostream& out, cam05::Point point) {
    out << '[' << point.x << ',' << point.y << ']';
}

template<typename Range>
void writePixels(std::ostream& out, const Range& points) {
    out << '[';
    const char* separator = "";
    for (const auto point : points) {
        out << separator;
        writePixel(out, point);
        separator = ",";
    }
    out << ']';
}

void writePointOrNull(std::ostream& out, const std::optional<cv::Point2d>& point) {
    if (point) {
        writeDirectedPoint(out, *point);
    } else {
        out << "null";
    }
}

void writeJson(std::ostream& out, const cam05::WorkingContact& contact) {
    out << "{\"ends\":[";
    writeDirectedPoint(out, contact.ends[0]);
    out << ',';
    writeDirectedPoint(out, contact.ends[1]);
    out << "],\"point\":";
    writePointOrNull(out, contact.point);
    out << ",\"overlap\":";
    if (contact.overlap) {
        writePixels(out, *contact.overlap);
    } else {
        out << "null";
    }
    out << ",\"reason\":\"" << contact.reason << "\"}";
}

void writeNativeOption(std::ostream& out, const cam05::NativeContactOption& option, bool selected) {
    out << "{\"point\":";
    writeDirectedPoint(out, option.point);
    out << ",\"corners\":";
    writePixels(out, option.corners);
    out << ",\"rank\":" << option.rank << ",\"verdict\":\"" << option.verdict
        << "\",\"paired_sections\":" << option.pairedSections << ",\"paper_sections\":" << option.paperSections
        << ",\"width_px\":" << option.width;
    if (option.centerline) {
        out << ",\"termination_evidence\":\"" << option.terminationEvidence
            << "\",\"transition_strength_lab\":" << option.transitionStrength
            << ",\"paired_edges_original_px\":[";
        const char* separator = "";
        for (const auto& edge : option.edges) {
            out << separator;
            writePixels(out, edge);
            separator = ",";
        }
        out << "],\"supported_centerline_original_px\":";
        writePixels(out, *option.centerline);
        if (selected) {
            out << ",\"at_crossing\":" << (option.atCrossing ? "true" : "false");
        }
    } else {
        out << ",\"width_change_px\":" << option.widthChange << ",\"flank_step_lab\":" << option.flankStep
            << ",\"ink_change_lab\":" << option.inkChange << ",\"transition_px\":";
        if (option.transition) {
            out << *option.transition;
        } else {
            out << "null";
        }
    }
    out << '}';
}

void writeJson(std::ostream& out, const cam05::NativeContactOption& option) {
    writeNativeOption(out, option, false);
}

void writeJson(std::ostream& out, const cam05::NativeContact& contact) {
    out << "{\"best\":";
    if (contact.best) {
        writeNativeOption(out, contact.options[*contact.best], true);
    } else {
        out << "null";
    }
    out << ",\"reason\":\"" << contact.reason << "\",\"options\":[";
    for (std::size_t i = 0; i < contact.options.size(); ++i) {
        if (i) {
            out << ',';
        }
        writeNativeOption(out, contact.options[i], contact.best == i);
    }
    out << "],\"old_point\":";
    writePointOrNull(out, contact.oldPoint);
    out << ",\"appearance\":";
    if (contact.appearance) {
        out << '[';
        const char* separator = "";
        for (double value : *contact.appearance) {
            out << separator << value;
            separator = ",";
        }
        out << ']';
    } else {
        out << "null";
    }
    out << ",\"identity_basis\":\"tail_anchor\"}";
}

void writeJson(std::ostream& out, const cam05::RidgeSeed& seed) {
    out << "{\"shaft_ends\":[{\"original_px\":";
    writeDirectedPoint(out, seed.outer);
    out << "},{\"original_px\":";
    writeDirectedPoint(out, seed.inner);
    out << "}],\"entry\":";
    if (seed.tip) {
        out << "{\"original_px\":";
        writeDirectedPoint(out, seed.inner);
        out << '}';
    } else {
        out << "null";
    }
    out << ",\"width_px\":" << seed.width << ",\"source\":\"paired_edges_to_frame\"}";
}

void writeJson(std::ostream& out, const cam05::RidgeTrack& track) {
    out << '[' << track.merit << ',';
    writeDirectedPoint(out, track.end);
    out << ',';
    writeDirectedPoint(out, track.border);
    out << ',' << track.width << ',';
    writeDirectedPoint(out, track.axis);
    out << ']';
}

void writeJson(std::ostream& out, const cam05::RidgeCap& cap) {
    out << '[' << cap.rank << ','
        << '[' << static_cast<int>(cap.point.x) << ',' << static_cast<int>(cap.point.y) << "],";
    writeDirectedPoint(out, cap.direction);
    out << ',' << cap.diameter << ',';
    writeDirectedPoint(out, cap.outer);
    out << ']';
}

void writeJson(std::ostream& out, const cam05::Candidate& candidate) {
    out << "{\"border\":";
    writePixel(out, candidate.axis[0]);
    out << ",\"end\":";
    writePixel(out, candidate.axis[1]);
    out << ",\"state\":\"" << candidate.state << "\",\"estimated_score\":";
    if (candidate.score) {
        out << *candidate.score;
    } else {
        out << "null";
    }
    out << ",\"range\":";
    if (candidate.range) {
        const auto [low, high] = *candidate.range;
        out << '[' << low;
        if (low != high) {
            out << ',' << high;
        }
        out << ']';
    } else {
        out << "null";
    }
    out << '}';
}

class JsonDirectedTrace final : public cam05::DirectedTrace, public cam05::ContactTrace, public cam05::RidgeTrace {
public:
    JsonDirectedTrace(const fs::path& file, bool auditCaps) : directory(file.parent_path()), out(file, std::ios::binary) {
        out.imbue(std::locale::classic());
        out << std::setprecision(17) << std::showpoint;
        out.exceptions(std::ios::failbit | std::ios::badbit);
        if (auditCaps) {
            packets.exceptions(std::ios::failbit | std::ios::badbit);
            packets.open(directory / "caps.bin", std::ios::binary);
        }
    }

    void seeds(const char* stage, const std::vector<cam05::TailSeed>& values) override {
        array(stage, values);
    }

    void collar(const std::optional<cam05::TailSeed>& seed) override {
        value("compact_collar", seed);
    }

    void spine(const cam05::TailSeed& seed) override {
        begin("tail_spine");
        writeJson(out, seed);
        out << "}\n";
    }

    void directions(const std::vector<cam05::SeedDirection>& values) override {
        array("directions_from_seed", values);
    }

    void ray(const std::optional<cam05::SeedRay>& ray) override {
        value("fit_seed_ray", ray);
    }

    void axes(const std::vector<cam05::DirectedAxis>& objects) override {
        array("directed_axes", objects);
    }

    void object(const cam05::WorkingContact& contact) override {
        begin("object_contact");
        out << '[';
        writePointOrNull(out, contact.point);
        out << ',';
        if (contact.overlap || contact.reason == std::string_view("no_clear_exit_from_overlap")) {
            out << "{\"reason\":\"" << contact.reason << '"';
            if (contact.overlap) {
                out << ",\"corners_work_px\":";
                writePixels(out, *contact.overlap);
            }
            out << '}';
        } else {
            out << "null";
        }
        out << ",\"" << contact.reason << "\"]}\n";
    }

    void working(const std::vector<cam05::WorkingContact>& contacts) override {
        array("working_contacts", contacts);
    }

    void lastBreak(const std::optional<cam05::NativeContactOption>& option) override {
        value("last_strip_break", option);
    }

    void native(const std::vector<cam05::NativeContact>& reviews) override {
        array("localize_native_contacts", reviews);
    }

    void paired(const std::vector<cam05::RidgeSeed>& seeds) override {
        array("paired_axes", seeds);
    }

    void maps(const std::vector<double>& rings, const std::vector<double>& evidence,
              const std::vector<float>& dark) override {
        raw("ridge-rings.f64", rings);
        raw("ridge-evidence.f64", evidence);
        raw("ridge-soft-dark.f32", dark);
    }

    void tracks(const std::vector<cam05::RidgeTrack>& rows) override {
        array("tracks", rows);
    }

    void capPacket(const std::vector<float>& gray, const std::vector<int32_t>& xy,
                   cv::Point2d direction, double flank, const std::vector<float>& merits,
                   const std::vector<int>& selected) override {
        if (!packets.is_open()) {
            return;
        }
        if (packets.tellp() == std::streampos(0)) {
            raw("ridge-gray.f32", gray);
        }
        const uint32_t sizes[]{static_cast<uint32_t>(merits.size()), static_cast<uint32_t>(selected.size())};
        const double parameters[]{direction.x, direction.y, flank};
        writeElements(packets, sizes, 2);
        writeElements(packets, parameters, 3);
        writeElements(packets, xy.data(), xy.size());
        writeElements(packets, merits.data(), merits.size());
        writeElements(packets, selected.data(), selected.size());
    }

    void caps(const std::vector<cam05::RidgeCap>& caps) override {
        array("inspect", caps);
    }

    void reconciled(const std::vector<cam05::Candidate>& candidates) override {
        array("reconcile", candidates);
    }

    void close() {
        if (packets.is_open()) {
            packets.close();
        }
        out.close();
    }

private:
    template<typename T>
    void raw(const char* name, const std::vector<T>& values) {
        std::ofstream file(directory / name, std::ios::binary);
        file.exceptions(std::ios::failbit | std::ios::badbit);
        writeElements(file, values.data(), values.size());
        file.close();
    }

    template<typename T>
    void array(const char* stage, const std::vector<T>& values) {
        begin(stage);
        out << '[';
        const char* separator = "";
        for (const auto& value : values) {
            out << separator;
            writeJson(out, value);
            separator = ",";
        }
        out << "]}\n";
    }

    template<typename T>
    void value(const char* stage, const std::optional<T>& item) {
        begin(stage);
        if (item) {
            writeJson(out, *item);
        } else {
            out << "null";
        }
        out << "}\n";
    }

    void begin(std::string_view stage) {
        out << "{\"stage\":\"" << stage << "\",\"call\":" << ++calls[stage] << ",\"value\":";
    }

    fs::path directory;
    std::ofstream packets;
    std::ofstream out;
    std::map<std::string_view, int> calls;
};

void writeStage(const fs::path& path, const cv::Mat& image) {
    std::ofstream out(path, std::ios::binary);
    if (!out) {
        throw std::runtime_error("cannot open stage output");
    }
    for (int y = 0; y < image.rows; ++y) {
        writeElements(out, image.ptr<uint8_t>(y), image.cols * image.elemSize());
    }
    out.close();
    if (!out) {
        throw std::runtime_error("failed to close stage output");
    }
}

void writeStages(const fs::path& path, const cam05_bgr_frame& frame, std::string_view option) {
    cv::setNumThreads(1);
    cv::ocl::setUseOpenCL(false);
    const cam05::Cancellation cancellation;
    const auto result = cam05::prepareRegistration(frame, cancellation);
    if (!fs::create_directory(path)) {
        throw std::runtime_error("stage output directory already exists");
    }
    writeStage(path / "work-0001.bgr", result.working);
    for (std::size_t i = 0; i < result.masks.size(); ++i) {
        writeStage(path / ("color_masks-0001-a" + std::to_string(i) + ".raw"), result.masks[i]);
    }
    for (std::size_t i = 0; i < result.transitions.size(); ++i) {
        const auto suffix = "-0001-a" + std::to_string(i) + ".raw";
        writeStage(path / ("transitions" + suffix), result.transitions[i]);
        std::ofstream out(path / ("boundary_samples" + suffix), std::ios::binary);
        if (!out) {
            throw std::runtime_error("cannot open boundary output");
        }
        for (const auto& point : result.boundarySamples[i]) {
            const double xy[] = {point.x, point.y};
            writeElements(out, xy, 2);
        }
        out.close();
        if (!out) {
            throw std::runtime_error("failed to close boundary output");
        }
    }
    JsonRegistrationTrace trace(path / "registration.jsonl");
    const auto registration = cam05::registerTarget(
        result, {static_cast<int>(frame.width), static_cast<int>(frame.height)}, cancellation, &trace);
    trace.close();
    if (option != "--stages") {
        JsonDirectedTrace stages(path / "directed.jsonl", option == "--cap-stages");
        if (registration.target) {
            const auto& target = *registration.target;
            const auto axes = cam05::detectDirectedAxes(result.working, target.workToPaper, cancellation, &stages);
            if (option == "--contact-stages" || option == "--cap-stages") {
                const cam05::Size work{result.working.cols, result.working.rows};
                const auto workingContacts = cam05::detectWorkingContacts(result.working, target.workToPaper, axes,
                                                                          cancellation, &stages);
                cam05::localizeNativeContacts(result.original, target, work, axes, workingContacts, cancellation, &stages);
                if (axes.empty()) {
                    cv::Mat gray;
                    cv::cvtColor(result.original, gray, cv::COLOR_BGR2GRAY);
                    const auto seeds = cam05::pairedAxes(gray, target, work, cancellation);
                    cam05::reviewRidge(result.original, gray, target, work, seeds, cancellation, &stages);
                }
            }
        }
        stages.close();
    }
}
#endif

int frameReplay(int argc, char** argv) {
    const uint32_t width = parseDimension(argv[2]);
    const uint32_t height = parseDimension(argv[3]);
    const uint32_t stride = parseDimension(argv[4]);
    const auto required = cam05::requiredBytes(width, height, stride);
    const uint64_t pixels = uint64_t{width} * height;
    if (required == 0 || required > std::numeric_limits<std::size_t>::max() ||
        required > 4 * cam05::maxPixels || required < pixels * 3) {
        throw std::runtime_error("invalid replay geometry or replay file exceeds 64 MB");
    }
    std::ifstream input(fs::path(argv[5]), std::ios::binary);
    auto bytes = readVector<uint8_t>(input, static_cast<std::size_t>(required));
    expectEof(input);
    const cam05_bgr_frame frame{bytes.data(), bytes.size(), width, height, stride};

    if (argc == 8) {
        const std::string_view option(argv[6]);
        if (option != "--stages" && option != "--directed-stages" && option != "--contact-stages" && option != "--cap-stages") {
            throw std::runtime_error("expected --stages, --directed-stages, --contact-stages or --cap-stages");
        }
#ifdef CAM05_WITH_OPENCV
        writeStages(fs::path(argv[7]), frame, option);
#else
        throw std::runtime_error("stage replay requires CAM05_WITH_OPENCV=ON");
#endif
    }

#ifdef CAM05_WITH_OPENCV
    cv::setNumThreads(1);
    cv::ocl::setUseOpenCL(false);
#endif
    const std::unique_ptr<cam05_engine, decltype(&cam05_destroy)> engine(cam05_create(1), cam05_destroy);
    if (!engine) {
        throw std::runtime_error("cannot create CAM-05 engine");
    }
    cam05_reply reply{};
    if (cam05_analyze(engine.get(), 1, &frame, &reply) != 0) {
        throw std::runtime_error("cannot construct ABI reply");
    }
    const std::unique_ptr<cam05_reply, decltype(&cam05_release_reply)> ownedReply(&reply, cam05_release_reply);
    writeElements(std::cout, reply.utf8, reply.byte_count);
    std::cout << '\n';
    return 0;
}

}  // namespace

int main(int argc, char** argv) {
    static_assert(sizeof(int) == 4 && sizeof(float) == 4 && sizeof(double) == 8);
    try {
        if (argc == 5 && std::string_view(argv[1]) == "kernel") {
            kernelReplay(argv[2], fs::path(argv[3]), fs::path(argv[4]));
            return 0;
        }
        if ((argc == 6 || argc == 8) && std::string_view(argv[1]) == "frame") {
            return frameReplay(argc, argv);
        }
        throw std::runtime_error(
            "usage: cam05_replay frame WIDTH HEIGHT STRIDE BGR_FILE [{--stages|--directed-stages|--contact-stages|--cap-stages} NEW_DIR]\n"
            "       cam05_replay kernel {strip|track|caps|cap-order} INPUT_PACKET OUTPUT_PACKET");
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
