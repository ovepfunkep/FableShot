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
    if (argc != 3 && !(argc == 4 && std::string(argv[3]) == "--rings")) return 2;
    const int w = std::stoi(argv[1]), h = std::stoi(argv[2]);
    if (w < 1 || h < 1 || w > 16384 || h > 16384) return 2;
    std::vector<std::uint8_t> pixels(w * h * 3);
    if (!std::cin.read(reinterpret_cast<char*>(pixels.data()), pixels.size()) ||
        std::cin.peek() != std::char_traits<char>::eof()) return 2;
    const std::atomic_bool cancelled{false};
    auto reply = score06::analyze(pixels.data(), w, h, 3 * w, 7, cancelled,
        argc == 4 ? score06::Mode::Rings : score06::Mode::Shafts);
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
