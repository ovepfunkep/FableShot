// Host probe for the printed rings only. One tightly packed BGR frame per process.
#include "input.hpp"
#include "preprocess.hpp"
#include <opencv2/core/ocl.hpp>

#include <algorithm>
#include <charconv>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <iomanip>
#include <iostream>
#include <locale>
#include <stdexcept>
#include <string_view>
#include <vector>
#ifdef _WIN32
#include <fcntl.h>
#include <io.h>
#endif

static uint32_t dimension(std::string_view text) {
    uint32_t value{};
    const auto end = text.data() + text.size();
    const auto result = std::from_chars(text.data(), end, value);
    if (result.ec != std::errc{} || result.ptr != end || value > cam05::maxSide) {
        throw std::invalid_argument("Invalid dimension");
    }
    return value;
}

int main(int argc, char** argv) try {
    if (argc != 3) throw std::invalid_argument("Usage: register WIDTH HEIGHT < image.bgr");
    const auto width = dimension(argv[1]), height = dimension(argv[2]);
    const auto bytes = cam05::requiredBytes(width, height, 3 * width);
    if (!bytes) throw std::invalid_argument("Unsupported image size");
#ifdef _WIN32
    if (_setmode(_fileno(stdin), _O_BINARY) == -1) throw std::runtime_error("Binary stdin failed");
#endif
    std::vector<uint8_t> pixels(static_cast<size_t>(bytes));
    if (!std::cin.read(reinterpret_cast<char*>(pixels.data()), pixels.size()) ||
        std::cin.peek() != std::char_traits<char>::eof() || std::cin.bad()) {
        throw std::runtime_error("Expected exactly one BGR frame");
    }

    cv::ocl::setUseOpenCL(false);
    cv::setNumThreads(1);
    const cam05_bgr_frame frame{pixels.data(), pixels.size(), width, height, 3 * width};
    const cam05::Size size{static_cast<int>(width), static_cast<int>(height)};
    const cam05::Cancellation cancel;
    using Clock = std::chrono::steady_clock;
    const auto start = Clock::now();
    const auto input = cam05::prepareRegistration(frame, cancel);
    const auto result = cam05::registerTarget(input, size, cancel);
    const double ms = std::chrono::duration<double, std::milli>(Clock::now() - start).count();

    std::cout.imbue(std::locale::classic());
    std::cout << std::setprecision(17);
    if (result.target) {
        const auto& H = result.target->originalToPaper;
        if (!std::isfinite(result.target->uncertainty) ||
            !std::all_of(H.begin(), H.end(), [](double v) { return std::isfinite(v); })) {
            throw std::runtime_error("Non-finite registration result");
        }
        std::cout << "{\"H\":[";
        for (size_t i = 0; i < H.size(); ++i) std::cout << (i ? "," : "") << H[i];
        std::cout << "],\"uncertaintyR\":" << result.target->uncertainty;
    } else {
        std::cout << "{\"H\":null,\"uncertaintyR\":null";
    }
    std::cout << ",\"ms\":" << ms << "}\n";
    return std::cout ? 0 : 1;
} catch (const std::exception& e) {
    std::cerr << "register: " << e.what() << '\n';
    return 1;
}
