package app.fableshot.android.webpilot;

import android.graphics.Rect;
import android.net.Uri;
import android.util.Size;
import com.getcapacitor.JSObject;
import java.io.File;
import java.nio.charset.StandardCharsets;
import java.util.HashSet;
import java.util.Set;
import java.util.concurrent.CancellationException;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** Adapts the private ABI reply. Only review evidence is sent to the WebView. */
final class Cam05Result {
    private static Object dimensions(Size size) {
        return size == null ? JSONObject.NULL : new JSObject().put("width", size.getWidth()).put("height", size.getHeight());
    }

    // Bound streams may differ from each other and from the delivered image. Never infer
    // detail from a requested size. The tier describes the long edge of the exact PNG.
    static JSObject resolution(VisionFrameCapture.Sample sample, Size analysis, Size preview, boolean fallback) {
        int edge = Math.max(sample.crop().width(), sample.crop().height());
        return new JSObject().put("boundAnalysis", dimensions(analysis)).put("boundPreview", dimensions(preview))
            .put("fallback", fallback).put("lumaSharpness", sample.sharpness())
            .put("cropTier", edge <= 640 ? "up-to-640" : edge < 1280 ? "641-1279" : "1280-plus");
    }

    // Score06 returns paper millimetres, not CAM-05 candidates. Preserve the
    // two lists separately and never turn pending points into draft tracks.
    private static JSONArray paperPoints(JSONArray mm) throws JSONException {
        JSONArray points = new JSONArray();
        for (int i = 0; i < mm.length(); i++) {
            JSONArray xy = mm.getJSONArray(i);
            if (xy.length() != 2 || !(xy.get(0) instanceof Number) || !(xy.get(1) instanceof Number))
                throw new JSONException("Invalid paper coordinates");
            points.put(point(finite(xy.getDouble(0)) / 200, finite(xy.getDouble(1)) / 200));
        }
        return points;
    }

    private static JSONArray paperDetails(JSONObject reply, String key, int count) throws JSONException {
        JSONArray details = reply.getJSONArray(key);
        if (details.length() != count) throw new JSONException("Score06 point count mismatch");
        for (int i = 0; i < count; i++) {
            JSONObject item = details.getJSONObject(i);
            JSONArray range = item.getJSONArray("range");
            double mm = finite(item.getDouble("uncertaintyMm"));
            if (item.has("ringOffsetMm") && (!(item.get("ringOffsetMm") instanceof Number) ||
                    Math.abs(finite(item.getDouble("ringOffsetMm"))) > 4))
                throw new JSONException("Invalid Score06 ring offset");
            // Up to 5 mm of contact uncertainty plus 4 mm of observed divider displacement.
            if (!(item.get("uncertaintyMm") instanceof Number) || mm < 0 || mm > 9 ||
                !(item.get("positionUncertain") instanceof Boolean) || !(item.get("nearby") instanceof Boolean) ||
                range.length() != 2 || range.getDouble(0) < 0 || range.getDouble(1) > 10 ||
                range.getDouble(0) > item.getDouble("score") || range.getDouble(1) < item.getDouble("score"))
                throw new JSONException("Invalid Score06 evidence");
        }
        return details;
    }

    private static JSONArray paperMatrix(JSONArray h, Cam05Raster.Geometry geometry) throws JSONException {
        if (h.length() != 9) throw new JSONException("Invalid Score06 homography");
        double[] values = new double[9];
        for (int i = 0; i < 9; i++) values[i] = finite(h.getDouble(i));
        JSONArray coefficients = new JSONArray();
        for (double value : geometry.originalToPaper(values)) coefficients.put(finite(value));
        return coefficients;
    }

    static JSObject adaptPaper(byte[] utf8, String sessionId, long requestId, long started,
                               VisionFrameCapture.Sample sample, File file) throws JSONException {
        JSONObject reply = new JSONObject(new String(utf8, StandardCharsets.UTF_8));
        Rect crop = sample.crop();
        String frameId = "capture-" + requestId;
        if (!"score06-paper/1".equals(reply.get("engine")) || !Boolean.TRUE.equals(reply.get("manualReview")) ||
            !Long.toString(requestId).equals(reply.get("requestId")) ||
            reply.getDouble("width") != crop.width() || reply.getDouble("height") != crop.height())
            throw new JSONException("Score06 reply does not match the frame");
        JSONArray proposals = paperPoints(reply.getJSONArray("proposals"));
        JSONArray pending = paperPoints(reply.getJSONArray("pending"));
        String status = reply.getString("status");
        boolean failed = "registration_failed".equals(status);
        Object matrix = JSONObject.NULL;
        JSONArray spots = null;
        if (failed) {
            if (reply.get("H") != JSONObject.NULL || proposals.length() != 0 || pending.length() != 0)
                throw new JSONException("Unexpected Score06 data without registration");
        } else {
            if (!(proposals.length() == 0 ? "check_manually" : "ok").equals(status))
                throw new JSONException("Invalid Score06 status");
            Cam05Raster.Geometry geometry = new Cam05Raster.Geometry(sample.width(), sample.height(),
                sample.rotation(), crop.left, crop.top);
            matrix = paperMatrix(reply.getJSONArray("H"), geometry);
            if ("triple".equals(reply.optString("registration"))) {
                JSONArray input = reply.getJSONArray("spotMatrices");
                if (input.length() != 3) throw new JSONException("Expected a complete strip");
                spots = new JSONArray();
                for (int i = 0; i < 3; ++i) spots.put(paperMatrix(input.getJSONArray(i), geometry));
            }
        }
        JSObject image = new JSObject().put("width", sample.width()).put("height", sample.height())
            .put("orientation", sample.rotation()).put("originalToPaper", matrix)
            .put("crop", new JSObject().put("x", crop.left).put("y", crop.top)
                .put("width", crop.width()).put("height", crop.height()));
        if (spots != null) image.put("spotMatrices", spots);
        JSObject paper = new JSObject().put("requestId", Long.toString(requestId)).put("manualReview", true)
            .put("status", status).put("proposals", proposals).put("pending", pending);
        if (reply.has("details") || reply.has("pendingDetails") || reply.has("registration")) {
            paper.put("registration", reply.getString("registration"))
                .put("balanced", reply.getBoolean("balanced"))
                .put("damageAdjusted", reply.getBoolean("damageAdjusted"))
                .put("details", paperDetails(reply, "details", proposals.length()))
                .put("pendingDetails", paperDetails(reply, "pendingDetails", pending.length()));
        }
        if (reply.has("scoreRanges")) paper.put("scoreRanges", reply.getJSONArray("scoreRanges"));
        if (reply.has("additional")) {
            JSONArray extra = reply.getJSONArray("additional"), converted = new JSONArray();
            for (int i = 0; i < extra.length(); i++) {
                JSONObject item = extra.getJSONObject(i);
                JSONArray xy = item.getJSONArray("point");
                converted.put(new JSObject().put("point", paperPoints(new JSONArray().put(xy)).getJSONObject(0))
                    .put("score", item.getInt("score")));
            }
            paper.put("additional", converted);
        }
        JSObject observation = new JSObject().put("schemaVersion", 1).put("sessionId", sessionId).put("frameId", frameId)
            .put("engineVersion", "score06-paper/1").put("registrationVersion", failed ? 0 : 1)
            .put("timestamp", sample.time() - started).put("image", image).put("candidates", new JSONArray())
            .put("calibration", new JSObject().put("quality", failed ? "unregistered" : "usable")
                .put("uncertaintyRadius", failed ? JSONObject.NULL : 5.0 / 200))
            .put("timingsMs", new JSObject().put("total", finite(reply.getDouble("ms"))))
            .put("score06", paper);
        return new JSObject().put("schemaVersion", 1).put("sessionId", sessionId)
            .put("observations", new JSONArray().put(observation)).put("tracks", new JSONArray())
            .put("frames", new JSONArray().put(new JSObject().put("frameId", frameId).put("url", Uri.fromFile(file).toString())));
    }

    static JSObject adapt(byte[] utf8, boolean test, String sessionId, String frameId, long requestId,
                          long started, VisionFrameCapture.Sample sample, File file) throws JSONException {
        JSONObject reply = new JSONObject(new String(utf8, StandardCharsets.UTF_8));
        String engine = test ? "cam05-test-only/1.0.0" : "cam05-reference/1.0.0";
        Rect crop = sample.crop();
        JSONObject dimensions = reply.getJSONObject("image");
        if (reply.getInt("abi") != 1 || !engine.equals(reply.get("engine")) ||
            !Long.toString(requestId).equals(reply.get("requestId")) ||
            dimensions.getInt("width") != crop.width() || dimensions.getInt("height") != crop.height()) {
            throw new JSONException("CAM-05 reply does not match the frame");
        }
        String status = reply.getString("status");
        if ("cancelled".equals(status)) throw new CancellationException();
        boolean registered = "ok".equals(status);
        if (!registered && !"unregistered".equals(status)) throw new JSONException("CAM-05 analysis failed");
        String mode = reply.optString("mode");
        if (registered && !"original".equals(mode) && !"ridge".equals(mode))
            throw new JSONException("Invalid CAM-05 mode");

        Cam05Raster.Geometry geometry = new Cam05Raster.Geometry(sample.width(), sample.height(),
            sample.rotation(), crop.left, crop.top);
        JSONObject calibration = reply.getJSONObject("calibration");
        JSONArray h = calibration.optJSONArray("H");
        boolean scoringEligible = calibration.getBoolean("scoringEligible");
        String coreQuality = calibration.optString("quality", "unregistered");
        // Eligibility is necessary, but must never override an unknown or unreliable calibration.
        boolean supported = (test ? "usable" : "supported_arc_geometry").equals(coreQuality);
        String quality = !registered || h == null || "unregistered".equals(coreQuality) ? "unregistered"
            : supported && scoringEligible ? "usable" : "unreliable";
        boolean canPropose = "usable".equals(quality);
        Object matrix = JSONObject.NULL;
        if (!"unregistered".equals(quality)) {
            if (h.length() != 9) throw new JSONException("Invalid CAM-05 homography");
            double[] values = new double[9];
            for (int i = 0; i < values.length; i++) values[i] = finite(h.getDouble(i));
            JSONArray coefficients = new JSONArray();
            for (double value : geometry.originalToPaper(values)) coefficients.put(finite(value));
            matrix = coefficients;
        }

        JSONArray input = reply.getJSONArray("candidates");
        JSONArray candidates = new JSONArray(), tracks = new JSONArray(), unassigned = new JSONArray();
        if (registered) {
            Set<String> seen = new HashSet<>();
            for (int i = 0; i < input.length(); i++) {
                JSONObject entry = input.getJSONObject(i);
                Object value = entry.get("id");
                if (!(value instanceof String || value instanceof Number)) throw new JSONException("Invalid CAM-05 candidate ID");
                String id = value.toString();
                if (id.isEmpty() || !seen.add(id)) throw new JSONException("Duplicate CAM-05 candidate ID");
                String state = switch (entry.getString("contactState")) {
                    case "visible", "visible_unassigned", "crossing", "bundle" -> entry.getString("contactState");
                    default -> "uncertain";
                };
                JSONArray contact = entry.optJSONArray("contactPx");
                if ("visible_unassigned".equals(state)) {
                    if (contact != null) unassigned.put(new JSObject().put("id", id)
                        .put("point", sensorPoint(contact, geometry)).put("scoreRange", canPropose ? scoreRange(entry) : JSONObject.NULL));
                    continue;
                }
                boolean visible = "visible".equals(state) && contact != null;
                boolean crossing = "crossing".equals(state);
                Object point = JSONObject.NULL;
                JSONArray paper = entry.optJSONArray("pointPaper");
                if (canPropose && visible && paper != null) point = point(finite(paper.getDouble(0)), finite(paper.getDouble(1)));
                Object radius = scalar(entry, "uncertaintyR");
                JSObject evidence = new JSObject().put("state", state)
                    .put("contact", visible ? sensorPoint(contact, geometry) : JSONObject.NULL)
                    .put("region", visible || crossing ? sensorRegion(entry.optJSONArray("regionPx"), geometry) : JSONObject.NULL)
                    .put("scoreRange", canPropose && (visible || crossing) ? scoreRange(entry) : JSONObject.NULL)
                    .put("scoreBasis", crossing ? "occlusion_location" : entry.isNull("scoreBasis")
                        ? JSONObject.NULL : entry.getString("scoreBasis"));
                Object paperRegion = visible || crossing
                    ? paperRegion(entry.optJSONArray("regionPx"), h, matrix) : JSONObject.NULL;
                JSONArray edges = new JSONArray();
                JSONArray support = entry.getJSONArray("edgeSupportPx");
                for (int edge = 0; edge < support.length(); edge++) edges.put(sensorPath(support.getJSONArray(edge), geometry, 2));
                candidates.put(contact(point, paperRegion, radius).put("id", id)
                    .put("axis", sensorPath(entry.getJSONArray("axisPx"), geometry, 2)).put("edgeSupport", edges)
                    .put("ending", crossing ? "interrupted" : visible ? "visible-contact" : "unknown")
                    .put("occlusion", crossing ? "occluded" : visible ? "clear" : "unknown")
                    .put("cam05", evidence));
                tracks.put(contact(point, paperRegion, radius).put("id", sessionId + "/" + frameId + "/" + id)
                    .put("bestFrameId", frameId).put("state", "provisional")
                    .put("observations", new JSONArray().put(new JSObject().put("frameId", frameId).put("candidateId", id))));
            }
        }
        JSObject image = new JSObject().put("width", sample.width()).put("height", sample.height())
            .put("orientation", sample.rotation()).put("originalToPaper", matrix)
            .put("crop", new JSObject().put("x", crop.left).put("y", crop.top)
                .put("width", crop.width()).put("height", crop.height()));
        String reason = reply.isNull("reason") ? "" : reply.optString("reason", "");
        if (!reason.matches("[a-z][a-z0-9_]{0,63}")) reason = registered ? "" : "unknown_registration_failure";
        JSObject observation = new JSObject().put("schemaVersion", 1).put("sessionId", sessionId).put("frameId", frameId)
            .put("engineVersion", engine).put("registrationVersion", matrix == JSONObject.NULL ? 0 : 1)
            .put("timestamp", sample.time() - started).put("image", image).put("candidates", candidates)
            .put("calibration", new JSObject().put("quality", quality).put("uncertaintyRadius", scalar(calibration, "uncertaintyR")))
            .put("timingsMs", reply.getJSONObject("timingsMs"))
            .put("cam05", new JSObject().put("requestId", Long.toString(requestId)).put("test", test)
                .put("scoringEligible", canPropose).put("unassigned", unassigned)
                 .put("status", status).put("reason", reason.isEmpty() ? JSONObject.NULL : reason)
                 .put("mode", registered ? mode : JSONObject.NULL));
        return new JSObject().put("schemaVersion", 1).put("sessionId", sessionId)
            .put("observations", new JSONArray().put(observation)).put("tracks", tracks)
            .put("frames", new JSONArray().put(new JSObject().put("frameId", frameId).put("url", Uri.fromFile(file).toString())));
    }

    private static double finite(double value) throws JSONException {
        if (!Double.isFinite(value)) throw new JSONException("Nonfinite CAM-05 number");
        return value;
    }

    private static Object scalar(JSONObject input, String key) throws JSONException {
        if (input.isNull(key)) return JSONObject.NULL;
        double value = finite(input.getDouble(key));
        if (value < 0) throw new JSONException("Negative CAM-05 uncertainty");
        return value;
    }

    private static Object scoreRange(JSONObject input) throws JSONException {
        if (input.isNull("scoreRange")) return JSONObject.NULL;
        JSONArray range = input.getJSONArray("scoreRange");
        double min = range.getDouble(0), max = range.getDouble(1);
        if (range.length() != 2 || min < 0 || max > 10 || min > max || min != Math.rint(min) || max != Math.rint(max))
            throw new JSONException("Invalid CAM-05 score range");
        return range;
    }

    private static JSObject point(double x, double y) { return new JSObject().put("x", x).put("y", y); }

    private static JSObject sensorPoint(JSONArray p, Cam05Raster.Geometry geometry) throws JSONException {
        if (p.length() != 2) throw new JSONException("Invalid CAM-05 point");
        double[] xy = geometry.sensorEdge(finite(p.getDouble(0)), finite(p.getDouble(1)));
        return point(xy[0], xy[1]);
    }

    private static JSONArray sensorPath(JSONArray path, Cam05Raster.Geometry geometry, int size) throws JSONException {
        if (path.length() != size) throw new JSONException("Invalid CAM-05 path");
        JSONArray output = new JSONArray();
        for (int i = 0; i < size; i++) output.put(sensorPoint(path.getJSONArray(i), geometry));
        return output;
    }

    private static Object sensorRegion(JSONArray path, Cam05Raster.Geometry geometry) throws JSONException {
        return path == null || path.length() < 3 ? JSONObject.NULL : sensorPath(path, geometry, path.length());
    }

    private static Object paperRegion(JSONArray path, JSONArray h, Object matrix) throws JSONException {
        if (path == null || path.length() < 3 || h == null || matrix == JSONObject.NULL) return JSONObject.NULL;
        JSONArray paper = new JSONArray();
        for (int i = 0; i < path.length(); i++) {
            JSONArray p = path.getJSONArray(i);
            double x = p.getDouble(0), y = p.getDouble(1);
            double w = h.getDouble(6)*x + h.getDouble(7)*y + h.getDouble(8);
            double u = (h.getDouble(0)*x + h.getDouble(1)*y + h.getDouble(2)) / w;
            double v = (h.getDouble(3)*x + h.getDouble(4)*y + h.getDouble(5)) / w;
            if (!Double.isFinite(u) || !Double.isFinite(v)) return JSONObject.NULL;
            paper.put(point(u, v));
        }
        return paper;
    }

    private static JSObject contact(Object point, Object region, Object radius) {
        return new JSObject().put("point", point).put("region", region).put("uncertaintyRadius", radius);
    }
}
