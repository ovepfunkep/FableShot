package app.fableshot.android.webpilot;

import android.graphics.ImageFormat;
import android.graphics.Rect;
import android.graphics.YuvImage;
import android.os.SystemClock;
import androidx.camera.core.ImageAnalysis;
import androidx.camera.core.ImageProxy;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.ByteBuffer;

/** Owns one sharp, recent YUV sample. ImageProxy never leaves the analyzer. */
final class VisionFrameCapture implements ImageAnalysis.Analyzer {
    static final int MAX_PIXELS = 1280 * 960;
    private static final long SAMPLE_INTERVAL_MS = 100;
    private static final long FRESH_MS = 850;
    private final Runnable frameReady;
    private Sample best;
    private volatile boolean stopped;
    private long lastSample = -SAMPLE_INTERVAL_MS;

    VisionFrameCapture(Runnable frameReady) { this.frameReady = frameReady; }

    @Override public void analyze(ImageProxy image) {
        try {
            long now = SystemClock.elapsedRealtime();
            if (stopped || now - lastSample < SAMPLE_INTERVAL_MS || image.getFormat() != ImageFormat.YUV_420_888 ||
                (long) image.getWidth() * image.getHeight() > MAX_PIXELS) return;
            lastSample = now;
            Rect crop = image.getCropRect();
            // NV21 needs an even crop origin and extent to keep chroma aligned.
            crop = new Rect((crop.left + 1) & ~1, (crop.top + 1) & ~1, crop.right & ~1, crop.bottom & ~1);
            if (crop.width() < 32 || crop.height() < 32) return;
            ImageProxy.PlaneProxy[] planes = image.getPlanes();
            double sharpness = sharpness(planes[0], crop);
            synchronized (this) {
                if (stopped || best != null && now - best.time < FRESH_MS && sharpness <= best.sharpness) return;
            }
            int rotation = image.getImageInfo().getRotationDegrees();
            Sample sample = copy(planes, image.getWidth(), image.getHeight(), crop, rotation, now, sharpness);
            synchronized (this) {
                if (stopped) return;
                boolean first = best == null;
                best = sample;
                if (first) frameReady.run();
            }
        } catch (IllegalArgumentException | IndexOutOfBoundsException ignored) {
            // Some devices may deliver a malformed frame. The next frame can still be sampled.
        } finally {
            image.close();
        }
    }

    synchronized Sample takeFresh() {
        if (stopped || best == null) return null;
        if (SystemClock.elapsedRealtime() - best.time > FRESH_MS) {
            best = null; // Notify the overlay when sampling resumes.
            return null;
        }
        Sample sample = best;
        stop();
        return sample;
    }

    synchronized void discard() { best = null; }

    synchronized void stop() { stopped = true; best = null; }

    private static double sharpness(ImageProxy.PlaneProxy plane, Rect crop) {
        ByteBuffer data = plane.getBuffer();
        int base = data.position(), row = plane.getRowStride(), pixel = plane.getPixelStride();
        long score = 0;
        int count = 0;
        // Sample luma Laplacians in the central area of the viewfinder.
        for (int y = crop.top + crop.height() / 8; y < crop.bottom - crop.height() / 8; y += 4) {
            for (int x = crop.left + crop.width() / 8; x < crop.right - crop.width() / 8; x += 4) {
                int i = base + y * row + x * pixel;
                int laplacian = 4 * (data.get(i) & 255) - (data.get(i - pixel) & 255) - (data.get(i + pixel) & 255)
                    - (data.get(i - row) & 255) - (data.get(i + row) & 255);
                score += laplacian * laplacian;
                count++;
            }
        }
        return (double) score / count;
    }

    private static Sample copy(ImageProxy.PlaneProxy[] planes, int width, int height, Rect crop,
                               int rotation, long time, double sharpness) {
        int area = crop.width() * crop.height();
        byte[] upright = new byte[area + area / 2];
        copyPlane(planes[0], crop, rotation, upright, 0, 1);
        Rect chroma = new Rect(crop.left / 2, crop.top / 2, crop.right / 2, crop.bottom / 2);
        copyPlane(planes[2], chroma, rotation, upright, area, 2);
        copyPlane(planes[1], chroma, rotation, upright, area + 1, 2);
        Rect rotated = switch (rotation) {
            case 0 -> new Rect(crop);
            case 90 -> new Rect(height - crop.bottom, crop.left, height - crop.top, crop.right);
            case 180 -> new Rect(width - crop.right, height - crop.bottom, width - crop.left, height - crop.top);
            case 270 -> new Rect(crop.top, width - crop.right, crop.bottom, width - crop.left);
            default -> throw new IllegalArgumentException("Unsupported camera rotation");
        };
        return new Sample(width, height, rotation, rotated, time, sharpness, upright);
    }

    private static void copyPlane(ImageProxy.PlaneProxy plane, Rect crop, int rotation, byte[] destination,
                                  int offset, int step) {
        ByteBuffer source = plane.getBuffer();
        int base = source.position(), row = plane.getRowStride(), pixel = plane.getPixelStride();
        int width = crop.width(), height = crop.height();
        for (int y = 0; y < height; y++) {
            int index = base + (crop.top + y) * row + crop.left * pixel;
            for (int x = 0; x < width; x++, index += pixel) {
                int rotated = switch (rotation) {
                    case 0 -> y * width + x;
                    case 90 -> x * height + height - 1 - y;
                    case 180 -> (height - 1 - y) * width + width - 1 - x;
                    case 270 -> (width - 1 - x) * height + y;
                    default -> throw new IllegalArgumentException("Unsupported camera rotation");
                };
                destination[offset + rotated * step] = source.get(index);
            }
        }
    }

    record Sample(int width, int height, int rotation, Rect crop, long time, double sharpness, byte[] upright) {
        void writeJpeg(File file) throws IOException {
            YuvImage image = new YuvImage(upright, ImageFormat.NV21, crop.width(), crop.height(), null);
            try (FileOutputStream stream = new FileOutputStream(file)) {
                if (!image.compressToJpeg(new Rect(0, 0, crop.width(), crop.height()), 90, stream)) {
                    throw new IOException("Camera frame could not be encoded");
                }
            }
        }
    }
}
