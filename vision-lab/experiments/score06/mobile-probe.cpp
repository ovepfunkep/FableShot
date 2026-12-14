// Host-only adapter for compare-mobile.py's fixed-size synthetic sheets.
#include "score06.hpp"
#include <cstdio>
#include <exception>
#include <iostream>
#include <vector>
#ifdef _WIN32
#include <fcntl.h>
#include <io.h>
#endif

int main() try {
#ifdef _WIN32
    if (_setmode(_fileno(stdin), _O_BINARY) == -1) return 1;
#endif
    std::vector<std::uint8_t> pixels(500 * 500 * 3);
    if (!std::cin.read(reinterpret_cast<char*>(pixels.data()), pixels.size()) ||
        std::cin.peek() != std::char_traits<char>::eof()) return 2;
    const std::atomic_bool cancelled{false};
    std::cout << score06::analyze(pixels.data(), 500, 500, 1500, 7, cancelled) << '\n';
    return std::cout ? 0 : 3;
} catch (const std::exception& e) {
    std::cerr << e.what() << '\n';
    return 4;
}
