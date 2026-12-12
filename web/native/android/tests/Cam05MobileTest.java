package app.fableshot.android.webpilot;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;
import static org.junit.Assume.assumeTrue;

import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Rect;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.concurrent.CancellationException;
import org.json.JSONException;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;

@RunWith(AndroidJUnit4.class)
public final class Cam05MobileTest {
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
