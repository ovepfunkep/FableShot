package app.fableshot.android.webpilot;

import android.os.Handler;
import android.os.Looper;
import java.nio.ByteBuffer;
import java.util.concurrent.CancellationException;

final class Cam05Native {
    private static native long nativeCreate(int abiVersion);
    private static native byte[] nativeAnalyze(long handle, long requestId, ByteBuffer uprightBgr,
                                               int width, int height, int rowStride,
                                               int rim, boolean vertical, double margin, boolean inner);
    private static native void nativeCancel(long handle, long requestId);
    private static native void nativeDestroy(long handle);

    static final class Job {
        private final Handler main = new Handler(Looper.getMainLooper());
        private final Runnable signal = this::signalCancel;
        final long requestId;
        private long handle;
        private boolean used;
        private volatile boolean cancelled;

        Job(long requestId) { this.requestId = requestId; }

        boolean cancelled() { return cancelled; }

        byte[] analyze(ByteBuffer pixels, int width, int height, int rowStride) {
            return analyze(pixels, width, height, rowStride, 200, false, 3, false);
        }

        byte[] analyze(ByteBuffer pixels, int width, int height, int rowStride,
                       int rim, boolean vertical, double margin, boolean inner) {
            if (!pixels.isDirect() || pixels.position() != 0)
                throw new IllegalArgumentException("Expected a direct BGR buffer at position zero");
            synchronized (this) {
                if (cancelled) throw new CancellationException();
                if (used) throw new IllegalStateException("Frame already analyzed");
                used = true;
            }
            System.loadLibrary("fableshot_cam05");
            long opened = nativeCreate(1);
            if (opened == 0) throw new IllegalStateException("CAM-05 ABI unavailable");
            try {
                synchronized (this) {
                    if (cancelled) throw new CancellationException();
                    handle = opened;
                }
                byte[] result = nativeAnalyze(opened, requestId, pixels, width, height, rowStride, rim, vertical, margin, inner);
                if (cancelled) throw new CancellationException();
                if (result == null) throw new IllegalStateException("CAM-05 JNI transport failure");
                return result;
            } finally {
                synchronized (this) {
                    // Join cancel operations before destroying the native handle.
                    nativeDestroy(opened);
                    handle = 0;
                    main.removeCallbacks(signal);
                }
            }
        }

        void cancel() {
            cancelled = true;
            signalCancel();
        }

        private synchronized void signalCancel() {
            if (handle == 0) return;
            nativeCancel(handle, requestId);
            // The first signal can race the core entering cam05_analyze and publishing its active ID.
            main.postDelayed(signal, 16);
        }
    }
}
