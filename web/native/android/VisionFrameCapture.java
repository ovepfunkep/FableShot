package app.fableshot.android.webpilot;

import android.graphics.ImageFormat;
import android.graphics.Rect;
import android.graphics.YuvImage;
import android.os.SystemClock;
import android.util.Size;
import androidx.camera.core.ImageAnalysis;
import androidx.camera.core.ImageProxy;
import androidx.camera.core.resolutionselector.AspectRatioStrategy;
import androidx.camera.core.resolutionselector.ResolutionSelector;
import androidx.camera.core.resolutionselector.ResolutionStrategy;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.util.ArrayList;
import java.util.List;

/** Owns one sharp, recent YUV sample. ImageProxy never leaves the analyzer. */
final class VisionFrameCapture implements ImageAnalysis.Analyzer {
    private static final int TARGET_WIDTH = 1280, TARGET_HEIGHT = 960;
    static final int MAX_PIXELS = TARGET_WIDTH * TARGET_HEIGHT;
    private static final long SAMPLE_INTERVAL_MS = 100;
    private static final long FRESH_MS = 850;
    private final Runnable frameReady;
    private final Runnable unsupportedSize;
    private Sample best;
    private volatile boolean stopped;
    private long lastSample = -SAMPLE_INTERVAL_MS;

    VisionFrameCapture(Runnable frameReady, Runnable unsupportedSize) {
        this.frameReady = frameReady;
        this.unsupportedSize = unsupportedSize;
    }

    static ResolutionSelector selector(int viewWidth, int viewHeight, boolean cam05, boolean fallback) {
        var builder = new ResolutionSelector.Builder();
        if (cam05) {
            Size target = fallback ? new Size(640, 480) : new Size(TARGET_WIDTH, TARGET_HEIGHT);
            builder.setAspectRatioStrategy(AspectRatioStrategy.RATIO_4_3_FALLBACK_AUTO_STRATEGY)
                .setResolutionStrategy(new ResolutionStrategy(target, ResolutionStrategy.FALLBACK_RULE_CLOSEST_LOWER_THEN_HIGHER));
        }
        return builder.setResolutionFilter((choices, degrees) ->
            rank(choices, degrees, viewWidth, viewHeight, cam05, fallback)).build();
    }

    private static long area(Size size) { return (long) size.getWidth() * size.getHeight(); }
    private static boolean fourThree(Size size) {
        return 3L * Math.max(size.getWidth(), size.getHeight()) == 4L * Math.min(size.getWidth(), size.getHeight());
    }

    // ResolutionFilter receives buffer sizes. Rotate only for the FILL_CENTER estimate.
    // min(w/viewW, h/viewH, 1280/longView) scaled by viewW*viewH avoids rounding
    // ties and accounts for the core's working long edge. Only ImageProxy knows the real crop.
    private static long usefulScale(Size size, int degrees, int viewWidth, int viewHeight) {
        boolean swap = degrees == 90 || degrees == 270;
        long w = swap ? size.getHeight() : size.getWidth();
        long h = swap ? size.getWidth() : size.getHeight();
        return Math.min(Math.min(w * viewHeight, h * viewWidth), (long) TARGET_WIDTH * Math.min(viewWidth, viewHeight));
    }

    static List<Size> rank(List<Size> choices, int degrees, int viewWidth, int viewHeight,
                           boolean cam05, boolean fallback) {
        List<Size> bounded = new ArrayList<>();
        int limit = cam05 && fallback ? 640 * 480 : MAX_PIXELS;
        Size smallest = null;
        for (Size size : choices) {
            if (area(size) <= limit) bounded.add(size);
            if (smallest == null || area(size) < area(smallest) ||
                area(size) == area(smallest) && size.getWidth() > smallest.getWidth()) smallest = size;
        }
        // Never invent a supported size or return an empty filter for a nonempty input.
        // An over-budget stream must fail explicitly before sampling, even on a broken HAL.
        if (bounded.isEmpty() && smallest != null) bounded.add(smallest);
        if (!cam05) return bounded; // Keep CameraX's legacy order.
        bounded.sort((a, b) -> {
            int scale = Long.compare(usefulScale(b, degrees, viewWidth, viewHeight),
                                     usefulScale(a, degrees, viewWidth, viewHeight));
            if (scale != 0) return scale;
            if (fourThree(a) != fourThree(b)) return fourThree(a) ? -1 : 1;
            int pixels = Long.compare(area(b), area(a));
            return pixels != 0 ? pixels : Integer.compare(b.getWidth(), a.getWidth());
        });
        return bounded;
    }

    @Override public void analyze(ImageProxy image) {
        try {
            long now = SystemClock.elapsedRealtime();
            if (stopped || now - lastSample < SAMPLE_INTERVAL_MS || image.getFormat() != ImageFormat.YUV_420_888) return;
            if ((long) image.getWidth() * image.getHeight() > MAX_PIXELS) {
                stop();
                unsupportedSize.run();
                return;
            }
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

    static Sample copy(ImageProxy.PlaneProxy[] planes, int width, int height, Rect crop,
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
