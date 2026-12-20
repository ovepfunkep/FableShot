package app.fableshot.android.webpilot;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;
import static org.junit.Assume.assumeTrue;

import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.ImageFormat;
import android.graphics.Rect;
import android.util.Size;
import androidx.camera.core.ImageProxy;
import androidx.camera.core.resolutionselector.AspectRatioStrategy;
import androidx.camera.core.resolutionselector.ResolutionStrategy;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.lang.reflect.Proxy;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.concurrent.CancellationException;
import java.util.concurrent.atomic.AtomicInteger;
import org.json.JSONException;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;

@RunWith(AndroidJUnit4.class)
public final class Cam05MobileTest {
    @Test public void paperBridgeSeparatesPendingAndConvertsMillimetres() throws Exception {
        var sample = new VisionFrameCapture.Sample(640, 480, 90, new Rect(20, 30, 460, 610), 120, 0, new byte[0]);
        var reply = new JSONObject("""
            {"engine":"score06-paper/1","requestId":"7","width":440,"height":580,"ms":2,
             "status":"ok","H":[0.005,0,-1,0,0.005,-1,0,0,1],"manualReview":true,
             "proposals":[[23,-40]],"pending":[[100,30]]}
            """);
        var result = Cam05Result.adaptPaper(reply.toString().getBytes(StandardCharsets.UTF_8),
            "session", 7, 100, sample, new File("/capture.png"));
        assertEquals(0, result.getJSONArray("tracks").length());
        var frame = result.getJSONArray("observations").getJSONObject(0);
        assertEquals(0, frame.getJSONArray("candidates").length());
        var paper = frame.getJSONObject("score06");
        assertTrue(paper.getBoolean("manualReview"));
        var point = paper.getJSONArray("proposals").getJSONObject(0);
        assertEquals(.115, point.getDouble("x"), 1e-12);
        assertEquals(-.2, point.getDouble("y"), 1e-12);
        assertEquals(.5, paper.getJSONArray("pending").getJSONObject(0).getDouble("x"), 1e-12);
        var h = frame.getJSONObject("image").getJSONArray("originalToPaper");
        // Pixel centre (223,160) on the crop maps to sensor edge (190.5,236.5).
        assertEquals(.115, h.getDouble(0)*190.5 + h.getDouble(1)*236.5 + h.getDouble(2), 1e-12);
        assertEquals(-.2, h.getDouble(3)*190.5 + h.getDouble(4)*236.5 + h.getDouble(5), 1e-12);
        reply.put("status", "registration_failed").put("H", JSONObject.NULL);
        try {
            Cam05Result.adaptPaper(reply.toString().getBytes(StandardCharsets.UTF_8),
                "session", 7, 100, sample, new File("/capture.png"));
            fail("Accepted proposals without a registration");
        } catch (JSONException expected) { /* invalid envelope */ }
    }

    @Test public void score06BlankSkipsClassicFallbackAndRequiresManualEntry() throws Exception {
        assumeTrue(Cam05Build.SCORE06);
        int w = 640, h = 480, stride = w * 3 + 16;
        var answer = new Cam05Native.Job(8).analyze(ByteBuffer.allocateDirect(h * stride), w, h, stride);
        var reply = new JSONObject(new String(answer, StandardCharsets.UTF_8));
        assertEquals(0, reply.getInt("attempts"));
        assertEquals("registration_failed", reply.getString("status"));
        assertTrue(reply.isNull("H"));
        assertTrue(reply.getBoolean("manualReview"));
        assertEquals(0, reply.getJSONArray("proposals").length());
        assertEquals(0, reply.getJSONArray("pending").length());
        var sample = new VisionFrameCapture.Sample(w, h, 0, new Rect(0, 0, w, h), 120, 0, new byte[0]);
        var result = Cam05Result.adaptPaper(answer, "session", 8, 100, sample, new File("/capture.png"));
        assertEquals(0, result.getJSONArray("tracks").length());
        var frame = result.getJSONArray("observations").getJSONObject(0);
        assertEquals(0, frame.getJSONArray("candidates").length());
        assertEquals("unregistered", frame.getJSONObject("calibration").getString("quality"));
        assertTrue(frame.getJSONObject("image").isNull("originalToPaper"));
        assertTrue(frame.getJSONObject("score06").getBoolean("manualReview"));
    }

    @Test public void selectorRanksRealBuffersByRotatedViewportAndBreaksTiesDeterministically() {
        var target = new Size(1280, 960);
        var portrait = new Size(960, 1280);
        var hd = new Size(1280, 720);
        var vga = new Size(640, 480);
        var large = new Size(1920, 1080);
        var wide = new Size(1536, 800); // Same area as target, limited to 1280 in core.
        var selector = VisionFrameCapture.selector(704, 1280, true, false);
        assertEquals(AspectRatioStrategy.RATIO_4_3_FALLBACK_AUTO_STRATEGY, selector.getAspectRatioStrategy());
        assertEquals(target, selector.getResolutionStrategy().getBoundSize());
        assertEquals(ResolutionStrategy.FALLBACK_RULE_CLOSEST_LOWER_THEN_HIGHER,
            selector.getResolutionStrategy().getFallbackRule());
        var filter = selector.getResolutionFilter();
        var choices = Arrays.asList(vga, large, hd, portrait, wide, target);
        for (int degrees : new int[]{90, 270}) {
            var expected = Arrays.asList(target, wide, hd, portrait, vga);
            assertEquals(expected, filter.filter(choices, degrees));
            assertEquals(expected, filter.filter(Arrays.asList(target, portrait, hd, vga, wide), degrees));
        }
        for (int degrees : new int[]{0, 180}) assertEquals(portrait, filter.filter(choices, degrees).get(0));
        assertEquals(vga, choices.get(0));
        // A 16:9 view retains more samples from HD than from a larger, square buffer.
        var square = new Size(1080, 1080);
        assertEquals(Arrays.asList(hd, square), VisionFrameCapture.rank(Arrays.asList(square, hd), 0, 1600, 900, true, false));
        assertEquals(Arrays.asList(square, hd), VisionFrameCapture.rank(Arrays.asList(hd, square), 0, 900, 900, true, false));
        assertEquals(Arrays.asList(vga, hd, target),
            VisionFrameCapture.rank(Arrays.asList(vga, large, hd, target), 90, 704, 1280, false, false));
    }

    @Test public void fallbackUsesOnlyAdvertisedSizesEvenWithoutVgaOrAnyBoundedSize() {
        var vga = new Size(640, 480);
        var hd = new Size(1280, 720);
        var medium = new Size(800, 600);
        var small = new Size(320, 240);
        var large = new Size(1920, 1080);
        var primary = VisionFrameCapture.selector(704, 1280, true, false).getResolutionFilter();
        assertEquals(Arrays.asList(vga), primary.filter(Arrays.asList(vga), 90));
        assertEquals(Arrays.asList(large), primary.filter(Arrays.asList(new Size(4000, 3000), large), 90));
        var retry = VisionFrameCapture.selector(704, 1280, true, true);
        assertEquals(vga, retry.getResolutionStrategy().getBoundSize());
        var filter = retry.getResolutionFilter();
        assertEquals(Arrays.asList(vga, small), filter.filter(Arrays.asList(small, hd, vga), 90));
        assertEquals(Arrays.asList(medium), filter.filter(Arrays.asList(large, hd, medium), 90));
        assertEquals(Arrays.asList(large), filter.filter(Arrays.asList(large), 90));
        assertTrue(filter.filter(Arrays.<Size>asList(), 90).isEmpty());
    }

    @Test public void oversizedDeliveryClosesWithoutReadingPlanesOrWaitingForReadiness() {
        var closed = new AtomicInteger();
        var failures = new AtomicInteger();
        var capture = new VisionFrameCapture(() -> fail("Oversized stream became ready"), failures::incrementAndGet);
        for (int i = 0; i < 2; i++) {
            var image = (ImageProxy) Proxy.newProxyInstance(ImageProxy.class.getClassLoader(), new Class<?>[]{ImageProxy.class},
                (proxy, method, args) -> switch (method.getName()) {
                    case "getFormat" -> ImageFormat.YUV_420_888;
                    case "getWidth" -> 1920;
                    case "getHeight" -> 1080;
                    case "close" -> { closed.incrementAndGet(); yield null; }
                    default -> throw new AssertionError(method.getName());
                });
            capture.analyze(image);
        }
        assertEquals(2, closed.get());
        assertEquals(1, failures.get());
        assertTrue(capture.takeFresh() == null);
    }

    @Test public void boundSizeCannotPromoteDeliveredVgaOrEnlargeTheCrop() throws Exception {
        var sample = VisionFrameCapture.copy(new ImageProxy.PlaneProxy[]{
            plane(640, 1, 480), plane(320, 1, 240), plane(320, 1, 240)
        }, 640, 480, new Rect(0, 64, 640, 416), 90, 1, 123.5);
        assertEquals(640, sample.width());
        assertEquals(480, sample.height());
        assertEquals(new Rect(64, 0, 416, 640), sample.crop());
        assertEquals(352 * 640 * 3 / 2, sample.upright().length);
        var info = Cam05Result.resolution(sample, new Size(1280, 960), null, false);
        assertEquals(1280, info.getJSONObject("boundAnalysis").getInt("width"));
        assertTrue(info.isNull("boundPreview"));
        assertEquals("up-to-640", info.getString("cropTier"));
        assertEquals(123.5, info.getDouble("lumaSharpness"), 0);
        var full = new VisionFrameCapture.Sample(1280,960,90,new Rect(128,0,832,1280),1,0,new byte[0]);
        assertEquals("1280-plus", Cam05Result.resolution(full, null, null, false).getString("cropTier"));
        assertTrue(Cam05Result.resolution(sample, null, null, true).getBoolean("fallback"));
    }

    private static ImageProxy.PlaneProxy plane(int row, int pixel, int height) {
        ByteBuffer data = ByteBuffer.allocateDirect(row * height + 5);
        data.position(5);
        return new ImageProxy.PlaneProxy() {
            public ByteBuffer getBuffer() { return data; }
            public int getRowStride() { return row; }
            public int getPixelStride() { return pixel; }
        };
    }

    @Test public void cameraCropAndVuSurvivePaddedPlanarAndInterleavedStrides() {
        int width = 1280, height = 960;
        Rect crop = new Rect(24, 106, 1256, 824);
        for (int step : new int[]{1, 2}) {
            var y = plane(width + 16, 1, height);
            var u = plane(width / 2 * step + 8, step, height / 2);
            var v = plane(width / 2 * step + 8, step, height / 2);
            // A red 2 x 2 block at a known sensor position, on a neutral black field.
            for (var p : new ImageProxy.PlaneProxy[]{u, v}) {
                var data = p.getBuffer();
                for (int i = data.position(); i < data.limit(); i++) data.put(i, (byte)128);
                data.put(data.position() + 70*p.getRowStride() + 44*step, (byte)(p == v ? 240 : 90));
            }
            for (int j = 140; j < 142; j++) for (int i = 88; i < 90; i++)
                y.getBuffer().put(5 + j*y.getRowStride() + i, (byte)81);
            for (int rotation : new int[]{0, 90, 180, 270}) {
                var sample = VisionFrameCapture.copy(new ImageProxy.PlaneProxy[]{y,u,v}, width, height, crop, rotation, 1, 0);
                Rect r = sample.crop();
                int w = r.width(), h = r.height();
                assertEquals(rotation % 180 == 0 ? 1232 : 718, w);
                assertEquals(1232 * 718, w * h);
                var raster = Cam05Raster.fromNv21(sample.upright(), w, h, w*3);
                var geometry = new Cam05Raster.Geometry(width, height, rotation, r.left, r.top);
                int red = 0;
                for (int index = 0; index < w*h; index++) {
                    if (raster.argb()[index] == 0xff000000) continue;
                    assertEquals(0xffff0000, raster.argb()[index]);
                    double[] sensor = geometry.sensorEdge(index % w, index / w);
                    assertTrue(sensor[0] >= 88 && sensor[0] < 90 && sensor[1] >= 140 && sensor[1] < 142);
                    red++;
                }
                assertEquals(4, red);
            }
        }
    }

    @Test public void realArm64CoreRejectsBlankMobileFrameThroughJni() throws Exception {
        assumeTrue(Cam05Build.ENABLED && !Cam05Build.TEST);
        int w = 720, h = 1280;
        byte[] nv21 = new byte[w*h*3/2];
        Arrays.fill(nv21, 0, w*h, (byte)235);
        Arrays.fill(nv21, w*h, nv21.length, (byte)128);
        var sample = new VisionFrameCapture.Sample(h, 960, 90, new Rect(120,0,840,h), 25, 0, nv21);
        var raster = Cam05Raster.fromNv21(nv21, w, h, 3*w + 16);
        byte[] answer = new Cam05Native.Job(7).analyze(raster.bgr(), w, h, raster.rowStride());
        JSONObject result = Cam05Result.adapt(answer, false, "synthetic", "capture-7", 7, 0, sample, new File("capture.png"));
        var observation = result.getJSONArray("observations").getJSONObject(0);
        assertEquals("cam05-reference/1.0.0", observation.getString("engineVersion"));
        assertEquals("unregistered", observation.getJSONObject("cam05").getString("status"));
        assertEquals("no_supported_arc_model", observation.getJSONObject("cam05").getString("reason"));
        assertTrue(observation.getJSONObject("image").isNull("originalToPaper"));
        assertEquals(0, result.getJSONArray("tracks").length());
    }

    @Test public void onlySupportedEligibleCalibrationCanProposeAPoint() throws Exception {
        String abi = """
            {"abi":1,"engine":"cam05-reference/1.0.0","requestId":"7","status":"ok","mode":"ridge",
             "image":{"width":320,"height":480},
             "calibration":{"quality":"supported_arc_geometry","H":[0.01,0,-1.6,0,0.01,-2.4,0,0,1],"scoringEligible":true},
             "timingsMs":{"total":0},"candidates":[{"id":1,"axisPx":[[10,10],[160,240]],"edgeSupportPx":[],
             "contactState":"visible","contactPx":[160,240],"pointPaper":[0,0],"scoreRange":[10,10]}]}
            """;
        var sample = new VisionFrameCapture.Sample(640,480,90,new Rect(80,80,400,560),25,0,new byte[0]);
        for (String json : new String[]{abi, abi.replace("supported_arc_geometry","unreliable"), abi.replace("true","false")}) {
            boolean usable = json.equals(abi);
            var result = Cam05Result.adapt(json.getBytes(StandardCharsets.UTF_8), false, "synthetic", "capture-7", 7, 0,
                sample, new File("capture.png"));
            var observation = result.getJSONArray("observations").getJSONObject(0);
            assertEquals(usable ? "usable" : "unreliable", observation.getJSONObject("calibration").getString("quality"));
            assertEquals(usable, observation.getJSONObject("cam05").getBoolean("scoringEligible"));
            assertEquals(!usable, result.getJSONArray("tracks").getJSONObject(0).isNull("point"));
            assertEquals(!usable, observation.getJSONArray("candidates").getJSONObject(0).getJSONObject("cam05").isNull("scoreRange"));
        }
    }

    @Test public void mapsCrossingAndUnassignedIndependentlyOfPaperProjection() throws Exception {
        String abi = """
            {"abi":1,"engine":"cam05-test-only/1.0.0","requestId":"9007199254740993","status":"ok","mode":"ridge",
             "image":{"width":440,"height":580},
             "calibration":{"quality":"usable","H":[0.01,0,0,0,0.01,0,0,0,1],"uncertaintyR":0.02,"scoringEligible":true},
             "timingsMs":{"total":0},"candidates":[
             {"id":"crossing","axisPx":[[0,0],[10,10]],"edgeSupportPx":[[[1,0],[11,10]]],
              "contactState":"crossing","contactPx":[10,10],"regionPx":[[9,9],[11,9],[11,11]],
              "pointPaper":[0.1,0.1],"uncertaintyR":0.03,"score":9,"scoreRange":[8,9],"scoreBasis":"occlusion_location"},
             {"id":"bundle","axisPx":[[0,0],[10,10]],"edgeSupportPx":[],"contactState":"bundle",
              "contactPx":[10,10],"pointPaper":[0.1,0.1],"score":9,"scoreRange":[8,9]},
             {"id":"uncertain","axisPx":[[0,0],[10,10]],"edgeSupportPx":[],"contactState":"uncertain",
              "contactPx":[10,10],"pointPaper":[0.1,0.1],"score":9,"scoreRange":[8,9]},
             {"id":"unassigned","contactState":"visible_unassigned","contactPx":[0,0],"scoreRange":[8,9]}]}
            """;
        long request = 9007199254740993L;
        var sample = new VisionFrameCapture.Sample(640, 480, 90, new Rect(20, 30, 460, 610), 120, 0, new byte[0]);
        var file = new File("/cache/fableshot-vision/synthetic/capture.png");
        byte[] answer = abi.getBytes(StandardCharsets.UTF_8);
        JSONObject result = Cam05Result.adapt(answer, true, "synthetic", "capture-" + request, request, 0, sample, file);
        JSONObject observation = result.getJSONArray("observations").getJSONObject(0);
        JSONObject crossing = observation.getJSONArray("candidates").getJSONObject(0);
        assertEquals("interrupted", crossing.getString("ending"));
        assertEquals("occluded", crossing.getString("occlusion"));
        assertTrue(crossing.isNull("point"));
        assertTrue(crossing.getJSONObject("cam05").isNull("contact"));
        assertEquals(8, crossing.getJSONObject("cam05").getJSONArray("scoreRange").getInt(0));
        var candidates = observation.getJSONArray("candidates");
        var tracks = result.getJSONArray("tracks");
        assertEquals(3, tracks.length());
        for (int i = 0; i < tracks.length(); i++) assertTrue(tracks.getJSONObject(i).isNull("point"));
        for (int i = 1; i < candidates.length(); i++) {
            var candidate = candidates.getJSONObject(i);
            assertTrue(candidate.isNull("point"));
            assertTrue(candidate.getJSONObject("cam05").isNull("contact"));
            assertTrue(candidate.getJSONObject("cam05").isNull("scoreRange"));
        }
        JSONObject unassigned = observation.getJSONObject("cam05").getJSONArray("unassigned").getJSONObject(0);
        assertEquals(30.5, unassigned.getJSONObject("point").getDouble("x"), 0);
        assertEquals(459.5, unassigned.getJSONObject("point").getDouble("y"), 0);
        try {
            Cam05Result.adapt(answer, true, "synthetic", "capture-1", 1, 0, sample, file);
            fail("Accepted a reply from a different request");
        } catch (JSONException expected) { }
    }

    @Test public void preservesRealCoreRegistrationRefusalAndNullCalibration() throws Exception {
        String abi = """
            {"abi":1,"engine":"cam05-reference/1.0.0","requestId":"1","status":"unregistered","mode":null,
             "image":{"width":32,"height":32},"calibration":{"quality":null,"H":null,"uncertaintyR":null,"scoringEligible":false},
             "timingsMs":{"total":15,"registration":14},"reason":"no_supported_arc_model","candidates":[]}
            """;
        var sample = new VisionFrameCapture.Sample(32,32,0,new Rect(0,0,32,32),120,0,new byte[0]);
        JSONObject result = Cam05Result.adapt(abi.getBytes(StandardCharsets.UTF_8), false, "synthetic", "capture-1", 1, 0, sample, new File("capture.png"));
        JSONObject observation = result.getJSONArray("observations").getJSONObject(0);
        assertEquals("unregistered", observation.getJSONObject("calibration").getString("quality"));
        assertEquals("no_supported_arc_model", observation.getJSONObject("cam05").getString("reason"));
        assertTrue(observation.getJSONObject("cam05").isNull("mode"));
        assertEquals(0, result.getJSONArray("tracks").length());
    }

    @Test public void testApkCallsTheAbiWithAStridedDirectBufferAndCannotReanalyze() throws Exception {
        assumeTrue(Cam05Build.TEST);
        long request = 9007199254740993L;
        var job = new Cam05Native.Job(request);
        ByteBuffer bgr = ByteBuffer.allocateDirect(31 * 112 + 96);
        byte[] answer = job.analyze(bgr, 32, 32, 112);
        assertNotNull(answer);
        var reply = new JSONObject(new String(answer, StandardCharsets.UTF_8));
        assertEquals("cam05-test-only/1.0.0", reply.getString("engine"));
        assertEquals(Long.toString(request), reply.getString("requestId"));
        try {
            job.analyze(bgr, 32, 32, 112);
            fail("Analyzed the same frame twice");
        } catch (IllegalStateException expected) { }
    }

    @Test public void rejectsTruncatedBgrBeforeCallingTheCore() {
        assumeTrue(Cam05Build.TEST);
        var job = new Cam05Native.Job(1);
        try {
            job.analyze(ByteBuffer.allocateDirect(31 * 112 + 95), 32, 32, 112);
            fail("Accepted a buffer missing the last BGR byte");
        } catch (IllegalStateException expected) {
            assertEquals("CAM-05 JNI transport failure", expected.getMessage());
        }
    }

    @Test public void cancelledJobCannotStartAnalysis() {
        var job = new Cam05Native.Job(1);
        job.cancel();
        try {
            job.analyze(ByteBuffer.allocateDirect(32 * 96), 32, 32, 96);
            fail("Started analysis after cancellation");
        } catch (CancellationException expected) { }
    }

    @Test public void frozenPngRoundTripsTheSameColorsAsTheAnalyzedBgr() {
        int width = 32, height = 34, stride = width * 3 + 16, area = width * height;
        byte[] nv21 = new byte[area * 3 / 2];
        Arrays.fill(nv21, 0, area, (byte) 16);
        Arrays.fill(nv21, area, nv21.length, (byte) 128);
        nv21[width - 1] = (byte) 235;
        nv21[2 * width] = (byte) 81;
        nv21[area + width] = (byte) 240;
        nv21[area + width + 1] = (byte) 90;

        var pixels = Cam05Raster.fromNv21(nv21, width, height, stride);
        var frozen = Bitmap.createBitmap(pixels.argb(), width, height, Bitmap.Config.ARGB_8888);
        var stream = new ByteArrayOutputStream();
        assertTrue(frozen.compress(Bitmap.CompressFormat.PNG, 100, stream));
        byte[] png = stream.toByteArray();
        var restored = BitmapFactory.decodeByteArray(png, 0, png.length);
        assertNotNull(restored);
        assertEquals(width, restored.getWidth());
        assertEquals(height, restored.getHeight());
        assertEquals(0xffff0000, restored.getPixel(0, 2));
        ByteBuffer bgr = pixels.bgr();
        for (int y = 0; y < height; y++) {
            for (int x = 0; x < width; x++) {
                int offset = y * stride + x * 3;
                int argb = 0xff000000 | Byte.toUnsignedInt(bgr.get(offset + 2)) << 16
                    | Byte.toUnsignedInt(bgr.get(offset + 1)) << 8 | Byte.toUnsignedInt(bgr.get(offset));
                assertEquals(argb, restored.getPixel(x, y));
            }
        }
    }
}
