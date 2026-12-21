package app.fableshot.android.webpilot;

import android.graphics.Rect;
import java.nio.ByteBuffer;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.concurrent.CancellationException;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

// Host integration test. The frame has already been decoded in the reference
// environment. Exercise the real Java job, JNI, envelope and camera geometry.
public final class Replay {
    public static void main(String[] args) throws Exception {
        Path root = Path.of(args[0]);
        JSONArray rows = new JSONObject(Files.readString(root.resolve("baseline.json"))).getJSONArray("rows");
        String session = "00000000-0000-4000-8000-000000000001";
        for (int i = 0; i < rows.length(); ++i) {
            JSONObject row = rows.getJSONObject(i);
            int n = row.getInt("ordinal"), w = row.getInt("width"), h = row.getInt("height");
            byte[] data = Files.readAllBytes(root.resolve(n + ".bgr"));
            if (data.length != w * h * 3) throw new AssertionError("Unexpected frame size");
            int stride = w * 3 + 16;
            ByteBuffer pixels = ByteBuffer.allocateDirect(h * stride);
            for (int y = 0; y < h; ++y) pixels.position(y * stride).put(data, y * w * 3, w * 3);
            pixels.rewind();
            long id = 9007199254740993L + i;
            Cam05Native.Job job = new Cam05Native.Job(id);
            byte[] raw = job.analyze(pixels, w, h, stride, row.optInt("rim", 200), row.optBoolean("vertical"),
                row.optDouble("margin", 3), row.optBoolean("inner"));
            Files.write(root.resolve(n + "-jni.json"), raw);
            int rotation = (i % 4) * 90;
            boolean swapped = rotation % 180 != 0;
            var frame = new VisionFrameCapture.Sample(swapped ? h + 8 : w + 4, swapped ? w + 4 : h + 8,
                rotation, new Rect(2, 4, 2 + w, 4 + h), 125L, 1.0, new byte[0]);
            var photo = root.resolve("capture.png").toFile();
            var adapted = Cam05Result.adaptPaper(raw, session, id, 100L, frame, photo);
            Files.writeString(root.resolve(n + "-bridge.json"), adapted.toString());
            if (i == 0) {
                try {
                    byte[] wrong = new JSONObject(new String(raw, java.nio.charset.StandardCharsets.UTF_8))
                        .put("details", new JSONArray()).toString().getBytes(java.nio.charset.StandardCharsets.UTF_8);
                    Cam05Result.adaptPaper(wrong, session, id, 100L, frame, photo);
                    throw new AssertionError("Accepted misaligned details");
                } catch (JSONException expected) { /* Required rejection. */ }
                try {
                    job.analyze(pixels, w, h, stride);
                    throw new AssertionError("Reused a one-shot job");
                } catch (IllegalStateException expected) { /* Required rejection. */ }
                Cam05Native.Job cancelled = new Cam05Native.Job(4);
                cancelled.cancel();
                try {
                    cancelled.analyze(pixels, w, h, stride);
                    throw new AssertionError("Ran a cancelled job");
                } catch (CancellationException expected) { /* Required rejection. */ }
            }
            System.out.println(n + " OK " + rotation);
        }
    }
}
