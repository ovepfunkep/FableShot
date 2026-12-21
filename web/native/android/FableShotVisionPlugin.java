package app.fableshot.android.webpilot;

import android.Manifest;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.Rect;
import android.hardware.display.DisplayManager;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import android.util.Size;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import androidx.activity.OnBackPressedCallback;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.camera.core.Camera;
import androidx.camera.core.CameraSelector;
import androidx.camera.core.CameraState;
import androidx.camera.core.ImageAnalysis;
import androidx.camera.core.Preview;
import androidx.camera.core.TorchState;
import androidx.camera.core.UseCaseGroup;
import androidx.camera.core.ViewPort;
import androidx.camera.lifecycle.ProcessCameraProvider;
import androidx.camera.view.PreviewView;
import androidx.core.content.ContextCompat;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import androidx.lifecycle.Lifecycle;
import androidx.lifecycle.Observer;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.util.LinkedHashMap;
import java.util.HashSet;
import java.util.Set;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.CancellationException;
import java.util.concurrent.atomic.AtomicLong;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

@CapacitorPlugin(name = "FableShotVision")
public final class FableShotVisionPlugin extends Plugin {
    private static final int SCHEMA = 1;
    private static final int RETAINED_SESSIONS = 2;
    private static final long START_TIMEOUT_MS = 10000;
    private static final String FRAME = "capture.jpg";
    private static final String CAM05_FRAME = "capture.png";
    private static final String FRAME_ID = "capture";
    private static final AtomicLong CAM05_REQUESTS = new AtomicLong();
    private static final Pattern SESSION = Pattern.compile("[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}");

    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final ExecutorService cameraWorker = Executors.newSingleThreadExecutor();
    private final Map<String, JSObject> results = new LinkedHashMap<>();
    // UI thread owns IDs until the encoder and its UI completion both retire.
    private final Set<String> encoding = new HashSet<>();
    private ActivityResultLauncher<String> permissionLauncher;
    private Attempt permissionOwner;
    private Attempt active;
    private File cache;
    private DisplayManager displays;
    private final DisplayManager.DisplayListener displayListener = new DisplayManager.DisplayListener() {
        @Override public void onDisplayAdded(int id) {}
        @Override public void onDisplayRemoved(int id) {}
        @Override public void onDisplayChanged(int id) {
            Attempt attempt = active;
            if (attempt == null || attempt.view == null || attempt.frozen != null) return;
            var display = attempt.view.preview.getDisplay();
            if (display != null && display.getDisplayId() == id && attempt.rotation != display.getRotation()) {
                attempt.view.preview.post(() -> updateBinding(attempt));
            }
        }
    };
    private final BroadcastReceiver screenOff = new BroadcastReceiver() {
        @Override public void onReceive(Context context, Intent intent) {
            if (active != null) abort(active, "background", true);
        }
    };

    @Override public void load() {
        cache = new File(getContext().getCacheDir(), "fableshot-vision");
        File[] directories = cache.listFiles();
        if (directories != null) for (File directory : directories) {
            if (SESSION.matcher(directory.getName()).matches()) deleteCapture(directory);
        }
        permissionLauncher = getActivity().getActivityResultRegistry().register("fableshot-vision-camera",
            new ActivityResultContracts.RequestPermission(), this::permissionResult);
        ContextCompat.registerReceiver(getContext(), screenOff, new IntentFilter(Intent.ACTION_SCREEN_OFF),
            ContextCompat.RECEIVER_NOT_EXPORTED);
        displays = (DisplayManager) getContext().getSystemService(Context.DISPLAY_SERVICE);
        displays.registerDisplayListener(displayListener, new Handler(Looper.getMainLooper()));
    }

    @PluginMethod public void capabilities(PluginCall call) {
        call.resolve(new JSObject().put("schemaVersion", SCHEMA).put("available", hasRearCamera()));
    }

    // Keep the legacy engine restricted to the original 400 mm face.
    // The Score06 bridge passes geometry only. Codes and X belong to target.ts.
    private static int paperRim(JSObject spec) {
        double d = spec.optDouble("diameterMm");
        if (!(spec.opt("diameterMm") instanceof Number) || !(d > 0 && d <= 9007199254740991L && d == Math.rint(d))) return 0;
        String id = spec.optString("profileId");
        if (!Cam05Build.SCORE06)
            return d == 400 && ("wa-indoor-outer-v1".equals(id) || "wa-indoor-full-x-v1".equals(id)) ? 200 : 0;
        return switch (id) {
            case "practice-full-10-v1" -> 200;
            case "wa-outdoor-full-v1" -> d == 800 || d == 1220 ? 200 : 0;
            case "wa-indoor-outer-v1", "wa-indoor-inner-v1" -> d == 400 || d == 600 ? 200 : 0;
            case "wa-indoor-full-x-v1" -> d == 400 ? 200 : 0;
            case "wa-outdoor-six-v1" -> d == 800 || d == 400 ? 120 : 0;
            case "wa-indoor-five-outer-v1" -> d == 400 || d == 600 || d == 1220 ? 100 : 0;
            case "wa-indoor-five-inner-v1", "wa-indoor-triple-outer-v1", "wa-indoor-triple-inner-v1" ->
                d == 400 || d == 600 ? 100 : 0;
            case "wa-indoor-triple-x-v1" -> d == 400 ? 100 : 0;
            default -> 0;
        };
    }

    @PluginMethod public void start(PluginCall call) {
        String id = sessionId(call);
        Integer expected = call.getInt("expectedCount"), capacity = call.getInt("capacity");
        JSObject spec = call.getObject("spec");
        if (id == null || !Integer.valueOf(SCHEMA).equals(call.getInt("schemaVersion")) || expected == null ||
            capacity == null || expected < 1 || expected > capacity || capacity > 12 || spec == null ||
            paperRim(spec) == 0) {
            call.reject("Несовместимый сеанс Vision.", "INVALID_SESSION");
            return;
        }
        getActivity().runOnUiThread(() -> {
            if (active != null || permissionOwner != null || encoding.contains(id) || results.containsKey(id)) {
                call.reject("Сканирование уже открыто.", "CAMERA_BUSY");
                return;
            }
            if (!foreground()) { call.reject("Сканирование приостановлено.", "BACKGROUND"); return; }
            if (!hasRearCamera()) { call.reject("Камера мишени недоступна.", "CAMERA_UNAVAILABLE"); return; }
            double shaftDiameter = spec.optDouble("shaftDiameterMm");
            if (Cam05Build.SCORE06 && (!(spec.opt("shaftDiameterMm") instanceof Number) ||
                    !(shaftDiameter >= 1 && shaftDiameter <= 20))) {
                call.reject("Для этой мишени отметь попадания вручную.", "INVALID_SESSION");
                return;
            }
            // Both pilots use the same frozen BGR frame, PNG and cancellation lifecycle.
            boolean cam05 = Cam05Build.SCORE06 || (Cam05Build.ENABLED && shaftDiameter == 6);
            Attempt attempt = new Attempt(id, expected, cam05);
            attempt.shaftDiameter = shaftDiameter;
            attempt.rim = paperRim(spec);
            attempt.vertical = spec.optString("profileId").startsWith("wa-indoor-triple-");
            attempt.inner = spec.optString("profileId").endsWith("-inner-v1");
            attempt.margin = 200 * shaftDiameter / spec.optDouble("diameterMm");
            active = attempt;
            call.resolve();
            sendEvent(attempt, "status", "status", "starting");
            if (ContextCompat.checkSelfPermission(getContext(), Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                open(attempt);
            } else {
                permissionOwner = attempt;
                try { permissionLauncher.launch(Manifest.permission.CAMERA); }
                catch (RuntimeException error) { permissionOwner = null; abort(attempt, "permission-denied", true); }
            }
        });
    }

    @PluginMethod public void finish(PluginCall call) {
        String id = sessionId(call);
        getActivity().runOnUiThread(() -> {
            JSObject ready = results.get(id);
            if (ready != null) { call.resolve(ready); return; }
            Attempt attempt = active;
            if (attempt == null || !attempt.id.equals(id)) { call.reject("Сеанс камеры завершён.", "SESSION_ENDED"); return; }
            if (attempt.finishCall != null) { call.reject("Кадр уже готовится.", "FINISH_IN_PROGRESS"); return; }
            boolean newFrame = attempt.frozen == null;
            if (newFrame && !freeze(attempt)) { call.reject("Кадр ещё недоступен.", "FRAME_NOT_READY"); return; }
            attempt.finishCall = call;
            if (attempt.cam05) {
                if (newFrame) notifyFinish(attempt);
                attempt.view.removeCallbacks(attempt.finishTimeout);
                startCam05(attempt);
                return;
            }
            encoding.add(id);
            VisionFrameCapture.Sample sample = attempt.frozen;
            worker.execute(() -> saveCapture(attempt, sample));
        });
    }

    @PluginMethod public void cancel(PluginCall call) { end(call, false); }
    @PluginMethod public void release(PluginCall call) { end(call, true); }

    private void end(PluginCall call, boolean release) {
        String id = sessionId(call);
        getActivity().runOnUiThread(() -> {
            if (active != null && active.id.equals(id)) abort(active, "closed", false);
            if (release && results.remove(id) != null) deleteCapture(new File(cache, id));
            call.resolve();
        });
    }

    @Override protected void handleOnResume() {
        getActivity().getWindow().getDecorView().post(() -> {
            if (active != null && active.view == null && permissionOwner == null && foreground()) open(active);
        });
    }

    @Override protected void handleOnPause() {
        if (active != null && active != permissionOwner) abort(active, "background", true);
    }

    @Override protected void handleOnStop() {
        if (active != null) abort(active, "background", true);
    }

    @Override protected void handleOnDestroy() {
        if (active != null) abort(active, "closed", false);
        permissionLauncher.unregister();
        getContext().unregisterReceiver(screenOff);
        displays.unregisterDisplayListener(displayListener);
        for (String id : results.keySet()) deleteCapture(new File(cache, id));
        results.clear();
        cameraWorker.shutdown();
        worker.shutdown();
    }

    private boolean hasRearCamera() { return getContext().getPackageManager().hasSystemFeature(PackageManager.FEATURE_CAMERA); }
    private boolean foreground() {
        PowerManager power = (PowerManager) getContext().getSystemService(Context.POWER_SERVICE);
        return getActivity().getLifecycle().getCurrentState().isAtLeast(Lifecycle.State.RESUMED) && power != null && power.isInteractive();
    }
    private static String sessionId(PluginCall call) {
        String id = call.getString("sessionId");
        return id != null && SESSION.matcher(id).matches() ? id : null;
    }

    private void permissionResult(boolean granted) {
        Attempt attempt = permissionOwner;
        permissionOwner = null;
        if (attempt == null || active != attempt) return;
        if (!granted) abort(attempt, "permission-denied", true);
        else if (foreground()) open(attempt);
    }

    private void open(Attempt attempt) {
        if (attempt.view != null) return;
        if (ContextCompat.checkSelfPermission(getContext(), Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            abort(attempt, "permission-denied", true);
            return;
        }
        try {
            attempt.view = new VisionCameraView(getActivity(), attempt.expected,
                () -> abort(attempt, "closed", true), () -> toggleTorch(attempt), () -> requestFinish(attempt));
            if (!Cam05Build.SCORE06) attempt.view.showEngine(attempt.cam05, Cam05Build.ENABLED, attempt.shaftDiameter);
            if (attempt.cam05 && Cam05Build.TEST) attempt.view.showTestBackend();
            Window window = getActivity().getWindow();
            View decor = window.getDecorView();
            WindowInsetsCompat insets = ViewCompat.getRootWindowInsets(decor);
            attempt.hiddenBars = WindowCompat.getInsetsController(window, decor);
            attempt.barsBehavior = attempt.hiddenBars.getSystemBarsBehavior();
            attempt.showStatus = insets == null || insets.isVisible(WindowInsetsCompat.Type.statusBars());
            attempt.showNavigation = insets == null || insets.isVisible(WindowInsetsCompat.Type.navigationBars());
            getActivity().addContentView(attempt.view, new ViewGroup.LayoutParams(-1, -1));
            ViewCompat.requestApplyInsets(attempt.view);
            attempt.hiddenBars.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
            attempt.hiddenBars.hide(WindowInsetsCompat.Type.systemBars());
            View web = getBridge().getWebView();
            attempt.webAccessibility = web.getImportantForAccessibility();
            web.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
            attempt.webHidden = true;
            attempt.back = new OnBackPressedCallback(true) {
                @Override public void handleOnBackPressed() { abort(attempt, "closed", true); }
            };
            getActivity().getOnBackPressedDispatcher().addCallback(getActivity(), attempt.back);
            attempt.view.preview.addOnLayoutChangeListener((view, left, top, right, bottom, a, b, c, d) -> updateBinding(attempt));
            attempt.view.postDelayed(attempt.startTimeout, START_TIMEOUT_MS);
        } catch (RuntimeException error) { abort(attempt, "camera-error", true); }
    }

    private void updateBinding(Attempt attempt) {
        if (active != attempt || attempt.frozen != null) return;
        var view = attempt.view.preview;
        var display = view.getDisplay();
        if (display == null || view.getWidth() == 0 || view.getHeight() == 0) return;
        int rotation = display.getRotation();
        if (attempt.rotation == rotation && attempt.previewWidth == view.getWidth() && attempt.previewHeight == view.getHeight()) return;
        try {
            stopCamera(attempt);
            attempt.view.opening();
            attempt.view.removeCallbacks(attempt.startTimeout);
            attempt.view.postDelayed(attempt.startTimeout, START_TIMEOUT_MS);
            attempt.rotation = rotation;
            attempt.previewWidth = view.getWidth();
            attempt.previewHeight = view.getHeight();
            attempt.hasFrame = false;
            attempt.ready = false;
            int binding = ++attempt.binding;
            var provider = ProcessCameraProvider.getInstance(getContext());
            provider.addListener(() -> {
                if (active != attempt || attempt.binding != binding) return;
                try {
                    attempt.provider = provider.get();
                    if (!attempt.provider.hasCamera(CameraSelector.DEFAULT_BACK_CAMERA)) {
                        abort(attempt, "camera-unavailable", true);
                        return;
                    }
                    attachUseCases(attempt, binding, false);
                } catch (Exception error) { abort(attempt, "camera-error", true); }
            }, ContextCompat.getMainExecutor(getContext()));
        } catch (RuntimeException error) { abort(attempt, "camera-error", true); }
    }

    // Retry an incompatible stream pair at most once, within the original startup deadline.
    private void streamFailed(Attempt attempt, int binding) {
        if (active != attempt || attempt.binding != binding || attempt.frozen != null) return;
        if (!attempt.cam05 || attempt.fallback || attempt.ready) {
            abort(attempt, "camera-error", true);
            return;
        }
        try {
            int next = ++attempt.binding;
            stopCamera(attempt);
            attempt.hasFrame = false;
            attempt.view.opening();
            attachUseCases(attempt, next, true);
        } catch (RuntimeException error) { abort(attempt, "camera-error", true); }
    }

    private void attachUseCases(Attempt attempt, int binding, boolean fallback) {
        int rotation = attempt.rotation;
        attempt.fallback = fallback;
        var sizes = VisionFrameCapture.selector(attempt.previewWidth, attempt.previewHeight, attempt.cam05, fallback);
        // Preview can take priority during joint negotiation. Keep its stream bounded too.
        var preview = new Preview.Builder().setTargetRotation(rotation);
        if (attempt.cam05) preview.setResolutionSelector(sizes);
        attempt.preview = preview.build();
        attempt.analysis = new ImageAnalysis.Builder().setTargetRotation(rotation).setResolutionSelector(sizes)
            .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST).build();
        attempt.preview.setSurfaceProvider(attempt.view.preview.getSurfaceProvider());
        attempt.capture = new VisionFrameCapture(() -> getActivity().runOnUiThread(() -> {
            if (active != attempt || attempt.binding != binding || attempt.frozen != null) return;
            attempt.hasFrame = true;
            publishReady(attempt);
        }), () -> getActivity().runOnUiThread(() -> streamFailed(attempt, binding)));
        attempt.analysis.setAnalyzer(cameraWorker, attempt.capture);
        UseCaseGroup.Builder group = new UseCaseGroup.Builder().addUseCase(attempt.preview).addUseCase(attempt.analysis);
        ViewPort viewport = attempt.view.preview.getViewPort();
        if (viewport == null) throw new IllegalStateException("Camera viewport unavailable");
        Camera camera;
        try {
            camera = attempt.provider.bindToLifecycle(getActivity(), CameraSelector.DEFAULT_BACK_CAMERA, group.setViewPort(viewport).build());
        } catch (IllegalArgumentException incompatibleStreams) {
            streamFailed(attempt, binding);
            return;
        }
        var info = attempt.analysis.getResolutionInfo();
        if (info != null && (long) info.getResolution().getWidth() * info.getResolution().getHeight() > VisionFrameCapture.MAX_PIXELS) {
            streamFailed(attempt, binding);
            return;
        }
        attempt.camera = camera;
        attempt.streamObserver = state -> {
            if (active != attempt || attempt.binding != binding || attempt.frozen != null) return;
            if (state == PreviewView.StreamState.STREAMING) {
                publishReady(attempt);
            } else if (attempt.ready) {
                attempt.capture.discard();
                awaitFreshFrame(attempt);
            }
        };
        attempt.view.preview.getPreviewStreamState().observe(getActivity(), attempt.streamObserver);
        attempt.cameraObserver = state -> {
            if (active != attempt || attempt.binding != binding || attempt.frozen != null || state.getError() == null) return;
            if (state.getError().getCode() == CameraState.ERROR_STREAM_CONFIG) {
                attempt.view.post(() -> streamFailed(attempt, binding));
            } else abort(attempt, "camera-error", true);
        };
        // LiveData can deliver immediately. Install torch controls before observing camera errors.
        if (camera.getCameraInfo().hasFlashUnit()) {
            attempt.view.torch.setVisibility(View.VISIBLE);
            attempt.torchObserver = state -> {
                if (active == attempt && attempt.binding == binding && attempt.frozen == null)
                    attempt.view.torchState(state != null && state == TorchState.ON);
            };
            camera.getCameraInfo().getTorchState().observe(getActivity(), attempt.torchObserver);
        }
        camera.getCameraInfo().getCameraState().observe(getActivity(), attempt.cameraObserver);
    }

    private void publishReady(Attempt attempt) {
        if (active != attempt || attempt.ready || !attempt.hasFrame || attempt.frozen != null ||
            attempt.view.preview.getPreviewStreamState().getValue() != PreviewView.StreamState.STREAMING) return;
        attempt.ready = true;
        attempt.view.removeCallbacks(attempt.startTimeout);
        attempt.view.frameReady();
        sendEvent(attempt, "status", "status", "scanning");
    }

    private void toggleTorch(Attempt attempt) {
        Camera camera = attempt.camera;
        int binding = attempt.binding;
        if (active != attempt || camera == null || attempt.frozen != null) return;
        try {
            boolean on = Integer.valueOf(TorchState.ON).equals(camera.getCameraInfo().getTorchState().getValue());
            var changed = camera.getCameraControl().enableTorch(!on);
            changed.addListener(() -> {
                if (active != attempt || attempt.binding != binding || attempt.camera != camera) return;
                try { changed.get(); }
                catch (Exception error) { attempt.view.torch.setVisibility(View.GONE); }
            }, ContextCompat.getMainExecutor(getContext()));
        } catch (RuntimeException error) { attempt.view.torch.setVisibility(View.GONE); }
    }

    private void requestFinish(Attempt attempt) {
        if (active != attempt || attempt.frozen != null || !freeze(attempt)) return;
        notifyFinish(attempt);
        attempt.view.postDelayed(attempt.finishTimeout, START_TIMEOUT_MS);
    }

    private void notifyFinish(Attempt attempt) {
        if (attempt.job == null) sendEvent(attempt, "finish-request", null, null);
        else {
            JSObject frozen = new JSObject().put("frameId", attempt.frameId())
                .put("requestId", Long.toString(attempt.job.requestId)).put("test", Cam05Build.TEST);
            if (Cam05Build.SCORE06) frozen.put("score06", true);
            notifyListeners("visionEvent", event(attempt, "finish-request").put("cam05", frozen));
        }
    }

    private void awaitFreshFrame(Attempt attempt) {
        attempt.hasFrame = attempt.ready = false;
        attempt.view.waitingForFrame();
        attempt.view.removeCallbacks(attempt.startTimeout);
        attempt.view.postDelayed(attempt.startTimeout, START_TIMEOUT_MS);
    }

    private boolean freeze(Attempt attempt) {
        if (attempt.capture == null || !attempt.ready) return false;
        var display = attempt.view.preview.getDisplay();
        if (display == null || display.getRotation() != attempt.rotation) {
            updateBinding(attempt);
            return false;
        }
        attempt.frozen = attempt.capture.takeFresh();
        if (attempt.frozen == null) {
            awaitFreshFrame(attempt);
            return false;
        }
        try {
            if (attempt.cam05) {
                attempt.frozenAt = SystemClock.elapsedRealtime();
                var analysis = attempt.analysis.getResolutionInfo();
                var preview = attempt.preview.getResolutionInfo();
                attempt.boundAnalysis = analysis == null ? null : analysis.getResolution();
                attempt.boundPreview = preview == null ? null : preview.getResolution();
                attempt.job = new Cam05Native.Job(CAM05_REQUESTS.incrementAndGet());
                attempt.view.fixingFrame();
                VisionFrameCapture.Sample sample = attempt.frozen;
                cameraWorker.execute(() -> prepareCam05(attempt, sample));
            } else {
                attempt.view.finishing();
            }
            stopCamera(attempt);
            return true;
        }
        catch (RuntimeException error) { abort(attempt, "camera-error", true); return false; }
    }

    private record PreparedFrame(Bitmap bitmap, ByteBuffer bgr, int stride) {}

    private void prepareCam05(Attempt attempt, VisionFrameCapture.Sample sample) {
        if (attempt.job.cancelled()) return;
        try {
            Rect crop = sample.crop();
            Cam05Raster.Pixels pixels = Cam05Raster.fromNv21(sample.upright(), crop.width(), crop.height(), 3 * crop.width());
            Bitmap bitmap = Bitmap.createBitmap(pixels.argb(), crop.width(), crop.height(), Bitmap.Config.ARGB_8888);
            getActivity().runOnUiThread(() -> {
                if (active != attempt || attempt.frozen != sample) {
                    bitmap.recycle();
                    return;
                }
                attempt.prepared = new PreparedFrame(bitmap, pixels.bgr(), pixels.rowStride());
                attempt.view.showFrozen(bitmap);
                // Give the frozen image a draw before dispatching analysis.
                attempt.view.postOnAnimation(() -> attempt.view.postOnAnimation(() -> {
                    attempt.frozenReady = true;
                    startCam05(attempt);
                }));
            });
        } catch (RuntimeException error) {
            getActivity().runOnUiThread(() -> abort(attempt, "camera-error", true));
        }
    }

    private void startCam05(Attempt attempt) {
        if (active != attempt || attempt.finishCall == null || !attempt.frozenReady || attempt.prepared == null) return;
        PreparedFrame prepared = attempt.prepared;
        VisionFrameCapture.Sample sample = attempt.frozen;
        attempt.prepared = null;
        encoding.add(attempt.id);
        worker.execute(() -> analyzeCam05(attempt, sample, prepared));
    }

    private void analyzeCam05(Attempt attempt, VisionFrameCapture.Sample sample, PreparedFrame prepared) {
        File directory = new File(cache, attempt.id);
        File file = new File(directory, CAM05_FRAME);
        String failure = "analysis-error";
        try {
            Rect crop = sample.crop();
            String digest = Cam05Build.SCORE06 ? null : Cam05Raster.bgrSha256(prepared.bgr(), crop.width(), crop.height(), prepared.stride());
            byte[] answer = attempt.job.analyze(prepared.bgr(), crop.width(), crop.height(), prepared.stride(),
                attempt.rim, attempt.vertical, attempt.margin, attempt.inner);
            JSObject result = Cam05Build.SCORE06
                ? Cam05Result.adaptPaper(answer, attempt.id, attempt.job.requestId, attempt.started, sample, file)
                : Cam05Result.adapt(answer, Cam05Build.TEST, attempt.id, attempt.frameId(),
                    attempt.job.requestId, attempt.started, sample, file);
            if (attempt.job.cancelled()) throw new CancellationException();
            if (!directory.mkdirs() && !directory.isDirectory()) throw new IOException("Camera cache unavailable");
            try (FileOutputStream stream = new FileOutputStream(file)) {
                if (!prepared.bitmap().compress(Bitmap.CompressFormat.PNG, 100, stream))
                    throw new IOException("Cannot encode frozen frame");
            }
            JSONObject observation = result.getJSONArray("observations").getJSONObject(0);
            if (!Cam05Build.SCORE06) observation.getJSONObject("cam05").put("bgrSha256", digest).put("pngBytes", file.length())
                .put("resolution", Cam05Result.resolution(sample, attempt.boundAnalysis, attempt.boundPreview, attempt.fallback));
            observation.getJSONObject("timingsMs")
                .put("frameAgeAtFreeze", attempt.frozenAt - sample.time())
                .put("freezeToPng", SystemClock.elapsedRealtime() - attempt.frozenAt);
            getActivity().runOnUiThread(() -> complete(attempt, result, directory));
            return;
        } catch (CancellationException error) {
            failure = "analysis-cancelled";
        } catch (IOException | JSONException | RuntimeException | LinkageError error) {
            // Return the UI outcome without publishing the private ABI response.
        }
        deleteCapture(directory);
        String reason = failure;
        getActivity().runOnUiThread(() -> {
            encoding.remove(attempt.id);
            abort(attempt, reason, true);
        });
    }

    private void saveCapture(Attempt attempt, VisionFrameCapture.Sample sample) {
        File directory = new File(cache, attempt.id);
        File file = new File(directory, FRAME);
        try {
            if (!directory.mkdirs() && !directory.isDirectory()) throw new IOException("Camera cache unavailable");
            sample.writeJpeg(file);
            JSObject result = result(attempt, sample, file);
            getActivity().runOnUiThread(() -> complete(attempt, result, directory));
        } catch (IOException | RuntimeException error) {
            deleteCapture(directory);
            getActivity().runOnUiThread(() -> { encoding.remove(attempt.id); if (active == attempt) abort(attempt, "camera-error", true); });
        }
    }

    private void complete(Attempt attempt, JSObject result, File directory) {
        encoding.remove(attempt.id);
        if (active != attempt) { deleteCapture(directory); return; }
        active = null;
        attempt.frozen = null;
        removeOverlay(attempt);
        results.put(attempt.id, result);
        if (results.size() > RETAINED_SESSIONS) {
            String oldest = results.keySet().iterator().next();
            results.remove(oldest);
            deleteCapture(new File(cache, oldest));
        }
        attempt.finishCall.resolve(result);
    }

    private void abort(Attempt attempt, String reason, boolean notify) {
        if (active != attempt) return;
        active = null;
        attempt.frozen = null;
        attempt.prepared = null;
        if (attempt.job != null) attempt.job.cancel();
        try { stopCamera(attempt); }
        catch (RuntimeException ignored) { reason = "camera-error"; }
        removeOverlay(attempt);
        if (notify) sendEvent(attempt, "aborted", "reason", reason);
        if (attempt.finishCall != null) {
            String message = switch (reason) {
                case "analysis-error" -> Cam05Build.SCORE06
                    ? "Не удалось проверить мишень. Пересними кадр или продолжи вручную."
                    : "Не удалось распознать стрелы. Пересними кадр или продолжи вручную.";
                case "analysis-cancelled" -> "Распознавание отменено.";
                default -> "Не удалось получить кадр.";
            };
            attempt.finishCall.reject(message, "SESSION_ENDED");
        }
    }

    private void stopCamera(Attempt attempt) {
        if (attempt.streamObserver != null) {
            attempt.view.preview.getPreviewStreamState().removeObserver(attempt.streamObserver);
            attempt.streamObserver = null;
        }
        if (attempt.capture != null) {
            attempt.capture.stop();
            attempt.capture = null;
        }
        if (attempt.camera != null) {
            var info = attempt.camera.getCameraInfo();
            if (attempt.cameraObserver != null) info.getCameraState().removeObserver(attempt.cameraObserver);
            if (attempt.torchObserver != null) info.getTorchState().removeObserver(attempt.torchObserver);
            attempt.cameraObserver = null;
            attempt.torchObserver = null;
            attempt.camera = null;
        }
        if (attempt.analysis != null) {
            ImageAnalysis analysis = attempt.analysis;
            attempt.analysis = null;
            try { analysis.clearAnalyzer(); }
            finally {
                try { attempt.provider.unbind(attempt.preview, analysis); }
                finally { attempt.preview.setSurfaceProvider(null); }
            }
        }
    }

    private void removeOverlay(Attempt attempt) {
        if (attempt.view != null) {
            attempt.view.removeCallbacks(attempt.startTimeout);
            attempt.view.removeCallbacks(attempt.finishTimeout);
            if (attempt.view.getParent() instanceof ViewGroup parent) parent.removeView(attempt.view);
            if (attempt.cam05) attempt.view.clearFrozen();
        }
        if (attempt.back != null) attempt.back.remove();
        if (attempt.webHidden) getBridge().getWebView().setImportantForAccessibility(attempt.webAccessibility);
        if (attempt.hiddenBars != null) {
            attempt.hiddenBars.setSystemBarsBehavior(attempt.barsBehavior);
            if (attempt.showStatus) attempt.hiddenBars.show(WindowInsetsCompat.Type.statusBars());
            if (attempt.showNavigation) attempt.hiddenBars.show(WindowInsetsCompat.Type.navigationBars());
        }
    }

    private void sendEvent(Attempt attempt, String kind, String field, String value) {
        JSObject event = event(attempt, kind);
        if (field != null) event.put(field, value);
        notifyListeners("visionEvent", event);
    }

    private static JSObject event(Attempt attempt, String kind) {
        return new JSObject().put("schemaVersion", SCHEMA).put("sessionId", attempt.id)
            .put("sequence", ++attempt.sequence).put("kind", kind);
    }

    private static JSObject result(Attempt attempt, VisionFrameCapture.Sample sample, File file) {
        Rect crop = sample.crop();
        VisionFaceEngine engine = new VisionFaceEngine(sample.upright(), crop.width(), crop.height());
        long start = SystemClock.elapsedRealtime();
        VisionFaceEngine.Face face = engine.register();
        long registered = SystemClock.elapsedRealtime();
        JSONArray candidates = new JSONArray(), tracks = new JSONArray();
        Object matrix = JSONObject.NULL;
        if (face != null) {
            JSONArray coefficients = new JSONArray();
            for (double v : face.originalToPaper(sample.width(), sample.height(), sample.rotation(), crop.left, crop.top))
                coefficients.put((Object) v);
            matrix = coefficients;
            for (VisionFaceEngine.Axis axis : engine.axes(face)) {
                String id = "axis-" + candidates.length();
                VisionFaceEngine.Contact contact = engine.contact(face, axis);
                JSONArray edges = new JSONArray();
                if (contact != null) edges.put(segment(sample, contact.left())).put(segment(sample, contact.right()));
                candidates.put(paperContact(face, contact).put("id", id).put("axis", segment(sample, axis)).put("edgeSupport", edges)
                    .put("ending", "unknown").put("occlusion", "unknown"));
                tracks.put(paperContact(face, contact).put("id", attempt.id + "/" + id).put("bestFrameId", FRAME_ID)
                    .put("state", "provisional").put("observations", new JSONArray().put(
                        new JSObject().put("frameId", FRAME_ID).put("candidateId", id))));
            }
        }
        JSObject image = new JSObject().put("width", sample.width()).put("height", sample.height()).put("orientation", sample.rotation())
            .put("crop", new JSObject().put("x", crop.left).put("y", crop.top).put("width", crop.width()).put("height", crop.height()))
            .put("originalToPaper", matrix);
        JSObject observation = new JSObject().put("schemaVersion", SCHEMA).put("engineVersion", "wa-frontal-nv21-v1")
            .put("sessionId", attempt.id).put("frameId", FRAME_ID).put("registrationVersion", face == null ? 0 : 1)
            .put("timestamp", sample.time() - attempt.started).put("image", image)
            .put("calibration", new JSObject().put("quality", face == null ? "unregistered" : "usable")
                .put("uncertaintyRadius", face == null ? JSONObject.NULL : face.uncertainty()))
            .put("candidates", candidates).put("timingsMs", new JSObject().put("registration", registered-start)
                .put("axes", SystemClock.elapsedRealtime()-registered));
        JSObject frame = new JSObject().put("frameId", FRAME_ID).put("url", Uri.fromFile(file).toString());
        return new JSObject().put("schemaVersion", SCHEMA).put("sessionId", attempt.id)
            .put("observations", new JSONArray().put(observation)).put("frames", new JSONArray().put(frame)).put("tracks", tracks);
    }

    private static JSObject originalPoint(VisionFrameCapture.Sample sample, double x, double y) {
        double[] p = VisionFaceEngine.original(x, y, sample.width(), sample.height(), sample.rotation(),
            sample.crop().left, sample.crop().top);
        return new JSObject().put("x", p[0]).put("y", p[1]);
    }

    private static JSONArray segment(VisionFrameCapture.Sample sample, VisionFaceEngine.Axis axis) {
        return new JSONArray().put(originalPoint(sample, axis.x1(), axis.y1()))
            .put(originalPoint(sample, axis.x2(), axis.y2()));
    }

    private static JSObject paperContact(VisionFaceEngine.Face face, VisionFaceEngine.Contact contact) {
        if (contact == null) return new JSObject().put("point", JSONObject.NULL).put("region", JSONObject.NULL)
            .put("uncertaintyRadius", JSONObject.NULL);
        double x = (contact.x() - face.x()) / face.radius(), y = (contact.y() - face.y()) / face.radius();
        double pad = contact.padding() / face.radius();
        JSONArray region = new JSONArray().put(point(x-pad, y-pad)).put(point(x+pad, y-pad))
            .put(point(x+pad, y+pad)).put(point(x-pad, y+pad));
        return new JSObject().put("point", point(x, y)).put("region", region).put("uncertaintyRadius", Math.hypot(pad, pad));
    }

    private static JSObject point(double x, double y) {
        return new JSObject().put("x", x).put("y", y);
    }

    private static void deleteCapture(File directory) {
        new File(directory, FRAME).delete();
        new File(directory, CAM05_FRAME).delete();
        directory.delete();
    }

    private final class Attempt {
        final String id;
        final int expected;
        final boolean cam05;
        double shaftDiameter, margin;
        int rim;
        boolean vertical, inner;
        final long started = SystemClock.elapsedRealtime();
        int sequence;
        boolean webHidden, showStatus, showNavigation, hasFrame, ready;
        boolean frozenReady, fallback;
        Size boundAnalysis, boundPreview;
        long frozenAt;
        int barsBehavior, webAccessibility, binding, previewWidth, previewHeight;
        int rotation = -1;
        VisionCameraView view;
        WindowInsetsControllerCompat hiddenBars;
        OnBackPressedCallback back;
        ProcessCameraProvider provider;
        Camera camera;
        Preview preview;
        ImageAnalysis analysis;
        VisionFrameCapture capture;
        VisionFrameCapture.Sample frozen;
        Cam05Native.Job job;
        PreparedFrame prepared;
        Observer<CameraState> cameraObserver;
        Observer<Integer> torchObserver;
        Observer<PreviewView.StreamState> streamObserver;
        PluginCall finishCall;
        final Runnable startTimeout = () -> abort(this, "camera-error", true);
        final Runnable finishTimeout = () -> abort(this, "camera-error", true);
        Attempt(String id, int expected, boolean cam05) { this.id = id; this.expected = expected; this.cam05 = cam05; }
        String frameId() { return "capture-" + job.requestId; }
    }
}
