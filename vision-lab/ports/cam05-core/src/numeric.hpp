#ifndef CAM05_NUMERIC_HPP
#define CAM05_NUMERIC_HPP

#include "cancellation.hpp"

#include <array>
#include <optional>
#include <string_view>
#include <utility>
#include <vector>

namespace cam05 {

struct Point {
    double x;
    double y;
};

struct Size {
    int width;
    int height;
};

using Matrix = std::array<double, 9>;
using Segment = std::array<Point, 2>;
using Corridor = std::array<Point, 4>;
using Interval = std::pair<double, double>;

struct Score {
    int points;
    bool lineCut;
    bool boundaryReview;
};

struct RidgeEnding {
    Point point;
    Point border;
    double width;
    Point initial;
    std::string_view state;
};

double roundEven(double value);
double quantile(std::vector<double> values, double fraction);
float numpyFloatSum(const float* values, std::size_t count);
double numpyDoubleSum(const double* values, std::size_t count);
Point pairedEdgeFlank(float dx, float dy, float width);
int pairedEdgeTipPad(float width);
double medianLabGap(std::vector<float> gaps);
std::vector<int> topCapIndices(const std::vector<float>& scores, const Cancellation&);
Size workSize(Size original);
Point originalToWork(Point point, Size original, Size work);
Point workToOriginal(Point point, Size original, Size work);
Matrix originalToWorkMatrix(Size original, Size work);
std::optional<Point> project(const Matrix& matrix, Point point);
std::optional<Interval> stripInterval(Point origin, Point direction, const Segment&, double halfWidth);
std::optional<Interval> overlapAtDisappearance(std::vector<Interval>, double margin);
std::optional<std::vector<Point>> planeCorridor(const Matrix&, const Corridor&);
void resolveRidgeOverlaps(std::vector<RidgeEnding>&, const Cancellation&);
Score score(Point point, std::optional<double> uncertainty = std::nullopt);
std::optional<double> ridgeContactUncertainty(
    const Matrix& originalToPaper, Point contact, Point paper, double width, double calibrationUncertainty);
std::array<int, 2> ridgeScoreRange(Point paper, double delta);
std::optional<std::array<int, 2>> scoreRange(
    const std::vector<Point>& convexPoints, std::optional<double> uncertainty);

}  // namespace cam05

#endif
