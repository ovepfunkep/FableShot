// Host-only probe. The same translation unit as the Android JNI build.
#include "score06.hpp"
#include <iostream>
#include <vector>
#include <string>
#ifdef _WIN32
#include <fcntl.h>
#include <io.h>
#include <windows.h>
#include <psapi.h>
#endif

int main(int argc, char** argv) try {
#ifdef _WIN32
    if (_setmode(_fileno(stdin), _O_BINARY) == -1) return 1;
#endif
    score06::Face face;
    if (argc == 5 || argc == 6) {
        const std::string shape = argv[3];
        if (shape != "full" && shape != "spot" && shape != "six" && shape != "triple") return 2;
        face = {shape == "full" ? 200 : shape == "six" ? 120 : 100, shape == "triple",
                std::stod(argv[4]), argc == 6 && std::string(argv[5]) == "inner"};
    } else if (argc != 3 && !(argc == 4 && std::string(argv[3]) == "--rings")) return 2;
    const int w = std::stoi(argv[1]), h = std::stoi(argv[2]);
    if (w < 1 || h < 1 || w > 16384 || h > 16384) return 2;
    std::vector<std::uint8_t> pixels(w * h * 3);
    if (!std::cin.read(reinterpret_cast<char*>(pixels.data()), pixels.size()) ||
        std::cin.peek() != std::char_traits<char>::eof()) return 2;
    const std::atomic_bool cancelled{false};
    auto reply = score06::analyze(pixels.data(), w, h, 3 * w, 7, cancelled,
        argc == 4 ? score06::Mode::Rings : score06::Mode::Shafts, face);
#ifdef _WIN32
    PROCESS_MEMORY_COUNTERS counters{};
    if (!GetProcessMemoryInfo(GetCurrentProcess(), &counters, sizeof(counters))) return 3;
    reply.insert(reply.size() - 1, ",\"peakBytes\":" + std::to_string(counters.PeakWorkingSetSize));
#endif
    std::cout << reply << '\n';
    return std::cout ? 0 : 3;
} catch (const std::exception& e) {
    std::cerr << e.what() << '\n';
    return 4;
}
