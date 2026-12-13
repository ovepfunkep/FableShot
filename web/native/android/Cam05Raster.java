package app.fableshot.android.webpilot;

import java.nio.ByteBuffer;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;

/** Coordinate conversion at the ABI boundary. Crop coordinates are upright pixel edges. */
final class Cam05Raster {
    record Geometry(int width, int height, int rotation, int left, int top) {
        double[] sensorEdge(double x, double y) {
            double u = x + left + .5;
            double v = y + top + .5;
            return switch (rotation) {
                case 0 -> new double[]{u, v};
                case 90 -> new double[]{v, height - u};
                case 180 -> new double[]{width - u, height - v};
                case 270 -> new double[]{width - v, u};
                default -> throw new IllegalArgumentException("Invalid rotation");
            };
        }

        double[] originalToPaper(double[] h) {
            // H * Translate(-0.5,-0.5) * A, expanded one row at a time.
            double u = left + .5;
            double v = top + .5;
            double[] result = new double[9];
            for (int i = 0; i < 9; i += 3) {
                double a = h[i], b = h[i+1], c = h[i+2] - a*u - b*v;
                switch (rotation) {
                    case 0 -> { result[i] = a; result[i+1] = b; }
                    case 90 -> { result[i] = b; result[i+1] = -a; c += a*height; }
                    case 180 -> { result[i] = -a; result[i+1] = -b; c += a*width + b*height; }
                    case 270 -> { result[i] = -b; result[i+1] = a; c += b*width; }
                    default -> throw new IllegalArgumentException("Invalid rotation");
                }
                result[i+2] = c;
            }
            return result;
        }
    }

    record Pixels(ByteBuffer bgr, int[] argb, int rowStride) {}

    // Hash only analyzed bytes, without touching the direct buffer's position or including padding.
    static String bgrSha256(ByteBuffer bgr, int width, int height, int stride) {
        try {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            ByteBuffer rows = bgr.duplicate();
            for (int y = 0; y < height; y++) {
                rows.limit(y * stride + width * 3).position(y * stride);
                digest.update(rows);
            }
            StringBuilder hex = new StringBuilder(64);
            for (byte b : digest.digest()) {
                hex.append(Character.forDigit((b & 255) >> 4, 16)).append(Character.forDigit(b & 15, 16));
            }
            return hex.toString();
        } catch (NoSuchAlgorithmException impossible) {
            throw new IllegalStateException(impossible);
        }
    }

    static Pixels fromNv21(byte[] nv21, int width, int height, int rowStride) {
        if (width < 32 || height < 32 || width > 8192 || height > 8192 ||
            (width & 1) != 0 || (height & 1) != 0 || (long) width * height > 16_000_000 ||
            rowStride < 3 * width || (long) rowStride * height > Integer.MAX_VALUE ||
            nv21.length != (long) width * height * 3 / 2) throw new IllegalArgumentException("Invalid NV21 frame");
        int area = width * height;
        int[] argb = new int[area];
        ByteBuffer bgr = ByteBuffer.allocateDirect(rowStride * height);
        for (int y = 0; y < height; y++) {
            int row = y * width;
            int chromaRow = area + (y / 2) * width;
            for (int x = 0; x < width; x++) {
                int chroma = chromaRow + (x & ~1);
                // BT.601 limited-range Y'CbCr. Camera device parity is checked separately.
                int luma = Math.max(0, (nv21[row + x] & 255) - 16) * 298;
                int v = (nv21[chroma] & 255) - 128;
                int u = (nv21[chroma + 1] & 255) - 128;
                int red = channel(luma + 409*v);
                int green = channel(luma - 100*u - 208*v);
                int blue = channel(luma + 516*u);
                int index = y * rowStride + x * 3;
                bgr.put(index, (byte) blue).put(index + 1, (byte) green).put(index + 2, (byte) red);
                argb[row + x] = 0xff000000 | red << 16 | green << 8 | blue;
            }
        }
        return new Pixels(bgr, argb, rowStride);
    }

    private static int channel(int value) { return Math.min(255, Math.max(0, (value + 128) >> 8)); }
}
