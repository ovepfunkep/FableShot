package app.fableshot.android.webpilot;

import java.util.ArrayList;
import java.util.List;

/** Single upright NV21 crop. All local coordinates refer to pixel edges. */
final class VisionFaceEngine {
    record Axis(double x1, double y1, double x2, double y2) {}
    // Point and edge evidence in upright crop pixels. Padding includes registration error.
    record Contact(double x, double y, double padding, Axis left, Axis right) {}
    private record End(boolean collar, double x, double y, double diameter, Axis left, Axis right) {}
    record Face(double x, double y, double radius, double uncertainty) {
        double[] originalToPaper(int w, int h, int rotation, int left, int top) {
            double cx = x + left, cy = y + top;
            return switch (rotation) {
                case 0 -> new double[]{1,0,-cx, 0,1,-cy, 0,0,radius};
                case 90 -> new double[]{0,-1,h-cx, 1,0,-cy, 0,0,radius};
                case 180 -> new double[]{-1,0,w-cx, 0,-1,h-cy, 0,0,radius};
                case 270 -> new double[]{0,1,-cx, -1,0,w-cy, 0,0,radius};
                default -> throw new IllegalArgumentException("Invalid orientation");
            };
        }
    }

    static double[] original(double x, double y, int w, int h, int rotation, int left, int top) {
        x += left;
        y += top;
        return switch (rotation) {
            case 0 -> new double[]{x,y};
            case 90 -> new double[]{y,h-x};
            case 180 -> new double[]{w-x,h-y};
            case 270 -> new double[]{w-y,x};
            default -> throw new IllegalArgumentException("Invalid orientation");
        };
    }

    private static final int GOLD = 1, RED = 2, BLUE = 3, BLACK = 4, WHITE = 5;
    final int width, height;
    private final byte[] data;

    VisionFaceEngine(byte[] nv21, int width, int height) {
        long area = (long) width * height;
        if (width < 2 || height < 2 || ((width | height) & 1) != 0 ||
            area > 1280 * 960 || nv21.length != area * 3 / 2) throw new IllegalArgumentException("Invalid NV21");
        this.width = width;
        this.height = height;
        data = nv21;
    }

    private int color(int x, int y) {
        int uv = width * height + (y / 2) * width + (x & ~1);
        int v = (data[uv] & 255) - 128, u = (data[uv+1] & 255) - 128;
        int luma = data[y * width + x] & 255;
        if (luma > 105 && u < -30 && v > -12 && v < 60) return GOLD;
        if (v > 42 && u < 15) return RED;
        if (u > 26 && v < 15) return BLUE;
        if (Math.abs(u) < 22 && Math.abs(v) < 22) {
            if (luma < 82) return BLACK;
            if (luma > 155) return WHITE;
        }
        return 0;
    }

    Face register() {
        // The gold disk area and centroid fit a frontal similarity only.
        int step = 2, count = 0;
        double sx = 0, sy = 0;
        for (int y = 0; y < height; y += step) {
            for (int x = 0; x < width; x += step) {
                if (color(x,y) != GOLD) continue;
                count++;
                sx += x + 1;
                sy += y + 1;
            }
        }
        if (count < 64) return null;
        double cx = sx/count, cy = sy/count;
        double radius = step * Math.sqrt(count / Math.PI) / .2;
        if (radius < 60 || cx-radius < 0 || cy-radius < 0 ||
            cx+radius >= width || cy+radius >= height) return null;

        // Measure held-out chromatic and luminance transitions across the face.
        // Every sector must agree. Perspective, glare or ambiguous boundaries can veto the fit.
        double worst = 0;
        for (int i = 0; i < 24; i++) {
            double angle = (i + .5) * Math.PI / 12;
            double dx = Math.cos(angle), dy = Math.sin(angle);
            for (int band = RED; band <= BLACK; band++) {
                double predicted = band * .2 * radius;
                int margin = (int)Math.ceil(.06 * radius);
                int start = (int)Math.round(predicted) - margin, end = start + margin * 2;
                int lastInner = -1, firstOuter = -1;
                for (int d = start; d <= end; d++) {
                    int c = color((int)(cx + dx*d), (int)(cy + dy*d));
                    if (c == band) {
                        if (firstOuter >= 0) return null;
                        lastInner = d;
                    } else if (c == band+1 && firstOuter < 0) firstOuter = d;
                }
                if (lastInner < start+1 || firstOuter < lastInner || firstOuter > end-1) return null;
                worst = Math.max(worst, Math.max(Math.abs(lastInner-predicted), Math.abs(firstOuter-predicted)));
            }
        }
        double uncertainty = (worst + 2) / radius;
        return uncertainty <= .055 ? new Face(cx,cy,radius,uncertainty) : null;
    }

    List<Axis> axes(Face face) {
        // Isolated neutral-dark connected components on the colored inner face.
        // The black annulus is excluded; clipped or merged components cannot establish contacts.
        int side = Math.min(256, (int) Math.ceil(1.2 * face.radius));
        double pitch = 1.2 * face.radius / side;
        double left = face.x - side * pitch / 2, top = face.y - side * pitch / 2;
        byte[] mask = new byte[side * side];
        for (int y = 0; y < side; y++) {
            for (int x = 0; x < side; x++) {
                double px = left + (x + .5) * pitch, py = top + (y + .5) * pitch;
                if (Math.hypot(px - face.x, py - face.y) < .57 * face.radius && color((int) px, (int) py) == BLACK)
                    mask[y * side + x] = 1;
            }
        }
        List<Axis> found = new ArrayList<>();
        int[] component = new int[mask.length];
        for (int seed = 0; seed < mask.length; seed++) {
            if (mask[seed] == 0) continue;
            int count = collect(mask, side, seed, component);
            if (count < 10) continue;
            Axis axis = fitAxis(component, count, side, pitch, left, top, face.radius);
            if (axis != null) found.add(axis);
            if (found.size() > 6) return java.util.Collections.emptyList();
        }
        return found;
    }

    private static int collect(byte[] mask, int side, int seed, int[] component) {
        int count = 1;
        component[0] = seed;
        mask[seed] = 0;
        for (int k = 0; k < count; k++) {
            int x = component[k] % side, y = component[k] / side;
            for (int j = Math.max(0, y - 1); j <= Math.min(side - 1, y + 1); j++) {
                for (int i = Math.max(0, x - 1); i <= Math.min(side - 1, x + 1); i++) {
                    int index = j * side + i;
                    if (mask[index] == 0) continue;
                    mask[index] = 0;
                    component[count++] = index;
                }
            }
        }
        return count;
    }

    Contact contact(Face face, Axis axis) {
        double x = (axis.x1 + axis.x2) / 2, y = (axis.y1 + axis.y2) / 2;
        double length = Math.hypot(axis.x2 - axis.x1, axis.y2 - axis.y1);
        double dx = (axis.x2 - axis.x1) / length, dy = (axis.y2 - axis.y1) / length;
        End first = trace(face, x, y, dx, dy, length);
        if (first == null) return null;
        End second = trace(face, x, y, -dx, -dy, length);
        if (second == null || first.collar == second.collar) return null;
        End tip = first.collar ? second : first;
        return new Contact(tip.x, tip.y, face.uncertainty * face.radius + tip.diameter + 1,
            tip.left, tip.right);
    }

    private int material(double x, double y) {
        return x < 0 || y < 0 || x >= width || y >= height ? 0 : color((int)x, (int)y);
    }

    private static boolean coloredPaper(int value) {
        return value == RED || value == BLUE || value == GOLD;
    }

    // Saturated material outside the supported face palette (e.g. a green nock).
    private boolean nockMaterial(double x, double y) {
        int uv = width * height + ((int)y / 2) * width + ((int)x & ~1);
        return material(x, y) == 0 && x >= 0 && x < width && y >= 0 && y < height &&
            Math.abs((data[uv] & 255) - 128) + Math.abs((data[uv+1] & 255) - 128) >= 70;
    }

    // Walk the original luma/chroma raster, one pixel per longitudinal section.
    // Stop at the first break. Never connect across a gap or the black annulus.
    private End trace(Face face, double x, double y, double dx, double dy, double length) {
        int limit = Math.max(3, (int)Math.ceil(.045 * face.radius));
        int startLow = 0, startHigh = 0, low = 0, high = 0;
        for (int step = 0; step <= length / 2 + limit + 3; step++) {
            double cx = x + step * dx, cy = y + step * dy;
            if (Math.hypot(cx - face.x, cy - face.y) >= .59 * face.radius) return null;
            if (material(cx, cy) != BLACK) {
                if (step < Math.max(5, length / 2 - 3)) return null;
                int diameter = high - low + 1;
                double middle = (low + high) * .5;
                double tx = cx - middle * dy, ty = cy + middle * dx;
                int collarLength = 0, nockLength = 0, paperLength = 0;
                // Both flanks and the continuation must resolve to the same colored paper.
                // A transverse bright band or a shaft resuming behind a gap vetoes the end.
                for (int i = 0; paperLength < 3 * diameter + 2; i++) {
                    double px = tx + i * dx, py = ty + i * dy;
                    double flank = diameter + 1;
                    int paper = material(px - flank * dy, py + flank * dx);
                    if (!coloredPaper(paper) || material(px + flank * dy, py - flank * dx) != paper) return null;
                    int band = 1 + (int)(5 * Math.hypot(px - face.x, py - face.y) / face.radius);
                    if (paper != band) return null;
                    int center = material(px, py);
                    if (center == WHITE && i == collarLength) {
                        if (++collarLength > 3 * diameter) return null;
                    } else if (collarLength >= 2 && paperLength == 0 && nockMaterial(px, py)) {
                        if (++nockLength > 5 * diameter) return null;
                    } else if (center == paper) paperLength++;
                    else return null;
                    // Allow one NV21 chroma cell at the transition. Beyond it the
                    // paper must be clear across the shaft width, not just on its axis.
                    double inner = Math.max(0, .5 * diameter - 1);
                    if (paperLength > 2 && (material(px - inner * dy, py + inner * dx) != paper ||
                        material(px + inner * dy, py - inner * dx) != paper)) return null;
                }
                if (collarLength > 0 && nockLength < 2) return null;
                double ex = cx - dx, ey = cy - dy;
                return new End(collarLength > 0, tx - .5 * dx, ty - .5 * dy, diameter,
                    new Axis(x - (startLow - .5)*dy, y + (startLow - .5)*dx,
                        ex - (low - .5)*dy, ey + (low - .5)*dx),
                    new Axis(x - (startHigh + .5)*dy, y + (startHigh + .5)*dx,
                        ex - (high + .5)*dy, ey + (high + .5)*dx));
            }
            int a = 0, b = 0;
            while (a > -limit && material(cx - (a-1)*dy, cy + (a-1)*dx) == BLACK) a--;
            while (b < limit && material(cx - (b+1)*dy, cy + (b+1)*dx) == BLACK) b++;
            if (b-a+1 < 2 || b-a+1 > limit || !coloredPaper(material(cx - (a-1)*dy, cy + (a-1)*dx)) ||
                !coloredPaper(material(cx - (b+1)*dy, cy + (b+1)*dx))) return null;
            if (step == 0) {
                startLow = a;
                startHigh = b;
            } else if (Math.abs(a-low) > 2 || Math.abs(b-high) > 2 ||
                Math.abs(a-startLow) > 2 || Math.abs(b-startHigh) > 2) return null;
            low = a;
            high = b;
        }
        return null;
    }

    private static Axis fitAxis(int[] component, int count, int side, double pitch, double left, double top, double radius) {
        double sx = 0, sy = 0, xx = 0, yy = 0, xy = 0;
        for (int k = 0; k < count; k++) {
            int x = component[k] % side, y = component[k] / side;
            sx += x;
            sy += y;
            xx += x * x;
            yy += y * y;
            xy += x * y;
        }
        double mx = sx / count, my = sy / count;
        xx = xx / count - mx * mx;
        yy = yy / count - my * my;
        xy = xy / count - mx * my;
        double angle = .5 * Math.atan2(2 * xy, xx - yy);
        double dx = Math.cos(angle), dy = Math.sin(angle);
        double lo = 0, hi = 0, halfWidth = 0;
        for (int k = 0; k < count; k++) {
            double x = component[k] % side - mx, y = component[k] / side - my;
            double along = x * dx + y * dy;
            lo = Math.min(lo, along);
            hi = Math.max(hi, along);
            halfWidth = Math.max(halfWidth, Math.abs(y * dx - x * dy));
        }
        double length = hi - lo, thickness = 2 * halfWidth + 1;
        if (length * pitch < .14 * radius || thickness * pitch > .045 * radius ||
            length < 6 * thickness || count < .5 * length * thickness) return null;
        return new Axis(left + (mx + .5 + lo * dx) * pitch, top + (my + .5 + lo * dy) * pitch,
            left + (mx + .5 + hi * dx) * pitch, top + (my + .5 + hi * dy) * pitch);
    }
}
