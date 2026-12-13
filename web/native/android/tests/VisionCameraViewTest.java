package app.fableshot.android.webpilot;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertSame;
import static org.junit.Assert.assertTrue;

import android.graphics.Bitmap;
import android.graphics.drawable.BitmapDrawable;
import android.view.View;
import android.view.ViewGroup;
import android.widget.ImageView;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import java.util.ArrayList;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.Test;
import org.junit.runner.RunWith;

@RunWith(AndroidJUnit4.class)
public final class VisionCameraViewTest {
    @Test public void cam05ShowsTheSuppliedFrozenImageAndThumbReachableCancel() {
        var instrumentation = InstrumentationRegistry.getInstrumentation();
        instrumentation.runOnMainSync(() -> {
            var clicks = new AtomicInteger();
            var camera = new VisionCameraView(instrumentation.getTargetContext(), 3, clicks::incrementAndGet, () -> {}, () -> {});
            var bitmap = Bitmap.createBitmap(32, 48, Bitmap.Config.ARGB_8888);
            camera.fixingFrame();
            camera.showFrozen(bitmap);
            var matches = new ArrayList<View>();
            camera.findViewsWithText(matches, "Зафиксированный кадр мишени", View.FIND_VIEWS_WITH_CONTENT_DESCRIPTION);
            assertEquals(1, matches.size());
            assertSame(bitmap, ((BitmapDrawable) ((ImageView) matches.get(0)).getDrawable()).getBitmap());
            assertEquals(View.INVISIBLE, camera.preview.getVisibility());
            matches.clear();
            camera.findViewsWithText(matches, "Распознаём · 32×48", View.FIND_VIEWS_WITH_TEXT);
            assertEquals(1, matches.size());
            matches.clear();
            camera.findViewsWithText(matches, "Отмена", View.FIND_VIEWS_WITH_CONTENT_DESCRIPTION);
            assertEquals(1, matches.size());
            assertTrue(matches.get(0).performClick());
            assertEquals(1, clicks.get());
            camera.clearFrozen();
        });
    }

    @Test public void wrappingReadyHintDoesNotAlternateViewportHeightOnRebind() {
        var instrumentation = InstrumentationRegistry.getInstrumentation();
        instrumentation.runOnMainSync(() -> {
            var context = instrumentation.getTargetContext();
            var camera = new VisionCameraView(context, 3, () -> {}, () -> {}, () -> {});
            float density = context.getResources().getDisplayMetrics().density;
            int width = View.MeasureSpec.makeMeasureSpec(Math.round(240 * density), View.MeasureSpec.EXACTLY);
            int height = View.MeasureSpec.makeMeasureSpec(Math.round(680 * density), View.MeasureSpec.EXACTLY);
            camera.frameReady();
            camera.measure(width, height);
            camera.layout(0, 0, camera.getMeasuredWidth(), camera.getMeasuredHeight());
            int readyHeight = camera.preview.getHeight();
            assertTrue(readyHeight > 0);
            camera.opening();
            camera.measure(width, height);
            camera.layout(0, 0, camera.getMeasuredWidth(), camera.getMeasuredHeight());
            assertEquals(readyHeight, camera.preview.getHeight());
        });
    }

    @Test public void cameraActionCentersIconAndLabelAtBothWidths() {
        var instrumentation = InstrumentationRegistry.getInstrumentation();
        instrumentation.runOnMainSync(() -> {
            var context = instrumentation.getTargetContext();
            var clicks = new AtomicInteger();
            var camera = new VisionCameraView(context, 3, () -> {}, () -> {}, clicks::incrementAndGet);
            var actions = new ArrayList<View>();
            camera.findViewsWithText(actions, "Проверить найденные", View.FIND_VIEWS_WITH_CONTENT_DESCRIPTION);
            assertEquals(1, actions.size());
            ViewGroup action = (ViewGroup) actions.get(0);
            assertFalse(action.isEnabled());
            assertEquals(View.GONE, camera.torch.getVisibility());
            camera.torch.setVisibility(View.VISIBLE);
            for (int widthDp : new int[]{320, 390}) {
                float density = context.getResources().getDisplayMetrics().density;
                int width = Math.round(widthDp * density), height = Math.round(680 * density);
                camera.measure(View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.EXACTLY),
                    View.MeasureSpec.makeMeasureSpec(height, View.MeasureSpec.EXACTLY));
                camera.layout(0, 0, width, height);
                View icon = action.getChildAt(0), label = action.getChildAt(1);
                float iconCenter = (icon.getTop() + icon.getBottom()) / 2f;
                float labelCenter = (label.getTop() + label.getBottom()) / 2f;
                float groupCenter = (icon.getLeft() + label.getRight()) / 2f;
                assertEquals(action.getHeight() / 2f, iconCenter, 1);
                assertEquals(iconCenter, labelCenter, 1);
                assertEquals(action.getWidth() / 2f, groupCenter, 1);
                assertTrue(action.getHeight() >= Math.round(52 * density));
            }
            camera.frameReady();
            assertTrue(action.isEnabled());
            camera.waitingForFrame();
            assertFalse(action.isEnabled());
            camera.frameReady();
            assertTrue(action.isEnabled());
            action.performClick();
            assertEquals(1, clicks.get());
            camera.finishing();
            assertFalse(action.isEnabled());
        });
    }
}
