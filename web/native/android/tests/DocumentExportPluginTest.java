package app.fableshot.android.webpilot;

import static org.junit.Assert.*;

import android.app.Activity;
import android.content.Context;
import android.content.ContextWrapper;
import androidx.activity.result.ActivityResult;
import androidx.appcompat.app.AppCompatActivity;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;
import java.io.File;
import java.util.UUID;
import org.junit.Test;
import org.junit.runner.RunWith;

@RunWith(AndroidJUnit4.class)
public final class DocumentExportPluginTest {
    private static final String NAME = "diagnostics.zip";
    private static final String MIME = "application/zip";

    private static final class Call extends PluginCall {
        JSObject result;
        String failure;
        boolean resolved;
        Call(JSObject data) { super(null, "DocumentExport", "test", "export", data); }
        @Override public void resolve(JSObject data) { result = data; resolved = true; }
        @Override public void resolve() { resolved = true; }
        @Override public void reject(String msg) { failure = msg; }
        @Override public void reject(String msg, String code, Exception error) { failure = code; }
    }

    private static final class TestPlugin extends DocumentExportPlugin {
        final Context context;
        boolean failDispatch = true;
        TestPlugin(Context context) { this.context = context; }
        @Override public Context getContext() { return context; }
        @Override public AppCompatActivity getActivity() { throw new IllegalStateException("No activity for the picker"); }
        @Override void openDestination(PluginCall call, String token, File file) {
            if (failDispatch) super.openDestination(call, token, file);
            else call.getData().put("exportToken", token);
        }
    }

    private static JSObject metadata() { return new JSObject().put("name", NAME).put("mimeType", MIME); }

    private static String writeStage(DocumentExportPlugin plugin) {
        Call begin = new Call(metadata().put("size", 3));
        plugin.beginDiagnosticExport(begin);
        assertNull(begin.failure);
        assertTrue(begin.resolved);
        String token = begin.result.getString("token");
        assertNotNull(token);
        Call append = new Call(new JSObject().put("token", token).put("offset", 0).put("dataBase64", "AQID"));
        plugin.appendDiagnosticExport(append);
        assertNull(append.failure);
        assertTrue(append.resolved);
        return token;
    }

    private static Call finish(DocumentExportPlugin plugin, String token) {
        Call call = new Call(metadata().put("token", token).put("saveOnly", true));
        plugin.finishDiagnosticExport(call);
        return call;
    }

    @Test public void diagnosticSizeIsRecheckedAndOrdinaryZipRemainsUnbounded() {
        int cap = 160 * 1024 * 1024;
        assertTrue(DocumentExportPlugin.validExportLength(MIME, cap, cap));
        assertFalse(DocumentExportPlugin.validExportLength(MIME, cap + 1L, cap + 1));
        assertFalse(DocumentExportPlugin.validExportLength(MIME, cap + 1L, cap));
        assertFalse(DocumentExportPlugin.validExportLength(MIME, 2, 3));
        assertFalse(DocumentExportPlugin.validExportLength(MIME, 0, 0));
        assertFalse(DocumentExportPlugin.validExportLength("application/pdf", 3, 3));
        int pdfLimit = 64 * 1024 * 1024;
        assertTrue(DocumentExportPlugin.validExportLength("application/pdf", pdfLimit, pdfLimit));
        assertFalse(DocumentExportPlugin.validExportLength("application/pdf", pdfLimit, pdfLimit - 1));
        assertFalse(DocumentExportPlugin.validExportLength("application/pdf", pdfLimit + 1, pdfLimit + 1));
        assertTrue(DocumentExportPlugin.validExportLength(MIME, cap + 1L, null));
        assertFalse(DocumentExportPlugin.validExportLength("application/pdf", 12L * 1024 * 1024 + 1, null));
    }

    @Test public void synchronousFailureCancelAndRetryLeaveNoTemporaryFileOrBusyState() {
        Context target = InstrumentationRegistry.getInstrumentation().getTargetContext();
        File cache = new File(target.getCacheDir(), "diagnostic-test-" + UUID.randomUUID());
        assertTrue(cache.mkdir());
        try {
            TestPlugin plugin = new TestPlugin(new ContextWrapper(target) {
                @Override public File getCacheDir() { return cache; }
            });

            // Foreign finish/abort tokens must not clear somebody else's valid stage.
            String first = writeStage(plugin);
            File staged = new File(cache, "fableshot-export-" + first + ".bin");
            assertEquals(3L, staged.length());
            assertNotNull(finish(plugin, UUID.randomUUID().toString()).failure);
            plugin.abortDiagnosticExport(new Call(new JSObject().put("token", UUID.randomUUID().toString())));
            assertTrue(staged.isFile());

            // Use the real openDestination path until fetching the Activity throws synchronously.
            assertEquals("EXPORT_FAILED", finish(plugin, first).failure);
            assertFalse(staged.exists());
            plugin.abortDiagnosticExport(new Call(new JSObject().put("token", first)));

            // Simulate acceptance by the picker, then use the real cancellation callback writer.
            plugin.failDispatch = false;
            String second = writeStage(plugin);
            Call picker = finish(plugin, second);
            assertNull(picker.failure);
            assertFalse(picker.resolved);
            assertEquals(Integer.valueOf(3), picker.getInt("diagnosticBytes"));
            File cancelled = new File(cache, "fableshot-export-" + second + ".bin");
            assertTrue(cancelled.isFile());
            Call busy = new Call(metadata().put("size", 1));
            plugin.beginDiagnosticExport(busy);
            assertNotNull(busy.failure);
            plugin.writeSelectedDestination(picker, new ActivityResult(Activity.RESULT_CANCELED, null));
            assertTrue(picker.resolved);
            assertFalse(picker.result.getBoolean("saved", true));
            assertFalse(picker.result.getBoolean("opened", true));
            assertFalse(cancelled.exists());

            String third = writeStage(plugin);
            plugin.abortDiagnosticExport(new Call(new JSObject().put("token", third)));
            assertEquals(0, cache.list().length);
        } finally {
            File[] files = cache.listFiles();
            if (files != null) for (File file : files) file.delete();
            cache.delete();
        }
    }
}
