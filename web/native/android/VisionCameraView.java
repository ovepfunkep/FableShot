package app.fableshot.android.webpilot;

import android.content.Context;
import android.content.res.ColorStateList;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.view.Gravity;
import android.view.View;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;
import androidx.camera.view.PreviewView;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;

final class VisionCameraView extends LinearLayout {
    private static final int INK = 0xff0c1026;
    private static final int LIGHT = 0xfff7f9ff;
    private static final int OVERLAY = 0xe60c1026;
    final PreviewView preview;
    final View torch;
    private final ImageView frozen;
    private final View guide;
    private final View finishIcon;
    private final View finish;
    private final TextView finishLabel;
    private final TextView recognition;
    private final TextView hint;

    VisionCameraView(Context context, int expected, Runnable close, Runnable toggleTorch, Runnable check) {
        super(context);
        setOrientation(VERTICAL);
        setBackgroundColor(INK);
        setKeepScreenOn(true);
        setClickable(true);
        ViewCompat.setOnApplyWindowInsetsListener(this, (view, insets) -> {
            Insets safe = insets.getInsetsIgnoringVisibility(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
            setPadding(safe.left, safe.top, safe.right, safe.bottom);
            return insets;
        });

        FrameLayout stage = new FrameLayout(context);
        addView(stage, new LayoutParams(LayoutParams.MATCH_PARENT, 0, 1));
        preview = new PreviewView(context);
        preview.setImplementationMode(PreviewView.ImplementationMode.COMPATIBLE);
        preview.setScaleType(PreviewView.ScaleType.FILL_CENTER);
        stage.addView(preview, new FrameLayout.LayoutParams(-1, -1));
        frozen = new ImageView(context);
        frozen.setScaleType(ImageView.ScaleType.FIT_CENTER);
        frozen.setContentDescription("Зафиксированный кадр мишени");
        frozen.setVisibility(GONE);
        stage.addView(frozen, new FrameLayout.LayoutParams(-1, -1));
        guide = new Guide(context);
        stage.addView(guide, new FrameLayout.LayoutParams(-1, -1));

        View exit = iconButton(Icon.CLOSE, "Вернуться к тренировке", close);
        stage.addView(exit, atTop(Gravity.START, dp(48), dp(48)));
        TextView count = label("40 см · Ожидается " + expected, 13, LIGHT, true);
        count.setPadding(dp(12), 0, dp(12), 0);
        count.setBackground(shape(OVERLAY, 24));
        stage.addView(count, atTop(Gravity.CENTER_HORIZONTAL, -2, dp(40)));
        torch = iconButton(Icon.TORCH, "Включить фонарь", toggleTorch);
        torch.setVisibility(GONE);
        stage.addView(torch, atTop(Gravity.END, dp(48), dp(48)));

        LinearLayout footer = new LinearLayout(context);
        footer.setOrientation(VERTICAL);
        footer.setBackground(new GradientDrawable(GradientDrawable.Orientation.TL_BR, new int[]{0xff23365b, INK}));
        footer.setPadding(dp(12), dp(9), dp(12), dp(12));
        addView(footer, new LayoutParams(-1, -2));
        recognition = label("Проверка по снимку", 14, LIGHT, true);
        footer.addView(recognition, new LayoutParams(-1, -2));
        hint = label("Открываем камеру…", 13, 0xffcfdaef, false);
        hint.setAccessibilityLiveRegion(ACCESSIBILITY_LIVE_REGION_POLITE);
        LayoutParams hintSize = new LayoutParams(-1, -2);
        hintSize.topMargin = dp(4);
        footer.addView(hint, hintSize);

        LinearLayout action = new LinearLayout(context);
        action.setOrientation(HORIZONTAL);
        action.setGravity(Gravity.CENTER);
        action.setMinimumHeight(dp(52));
        action.setPadding(dp(12), dp(6), dp(12), dp(6));
        GradientDrawable fill = new GradientDrawable(GradientDrawable.Orientation.TL_BR, new int[]{0xffffffff, 0xffd9ebff});
        fill.setCornerRadius(dp(48));
        action.setBackground(new RippleDrawable(ColorStateList.valueOf(0x33215ae4), fill, null));
        action.setContentDescription("Проверить найденные");
        buttonAccessibility(action);
        finishIcon = new Icon(context, Icon.CHECK, INK);
        action.addView(finishIcon, new LayoutParams(dp(20), dp(20)));
        finishLabel = label("Проверить найденные", 16, INK, true);
        finishLabel.setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_NO);
        LayoutParams textSize = new LayoutParams(-2, -2);
        textSize.setMarginStart(dp(8));
        action.addView(finishLabel, textSize);
        action.setOnClickListener(v -> { if (guide.getVisibility() == GONE) close.run(); else check.run(); });
        LayoutParams actionSize = new LayoutParams(-1, -2);
        actionSize.topMargin = dp(9);
        footer.addView(action, actionSize);
        finish = action;
        finishReady(false);
    }

    void opening() {
        // A wrapping ready hint can resize PreviewView. Don't shrink it again on rebind.
        hint.setMinHeight(hint.getMeasuredHeight());
        hint.setText("Открываем камеру…");
        torch.setVisibility(GONE);
        finishReady(false);
    }
    void frameReady() { hint.setText("Умести мишень целиком и держи телефон ровно"); finishReady(true); }
    void waitingForFrame() { hint.setText("Удерживай телефон спокойно"); finishReady(false); }
    void finishing() { hint.setText("Проверяем кольца мишени…"); finishReady(false); torch.setEnabled(false); }
    void showEngine(boolean cam05, boolean included, double shaftDiameter) {
        recognition.setText(cam05 ? "CAM-05 · анализ снимка" : !included
            ? "Vision · CAM-05 не включён в сборку" : "Vision · CAM-05 поддерживает 6 мм (выбрано " + shaftDiameter + " мм)");
        finishLabel.setText("Снять и распознать");
        finish.setContentDescription("Снять и распознать");
    }
    void showTestBackend() { recognition.setText("Тест CAM-05 · синтетический результат"); }
    void fixingFrame() {
        hint.setText("Фиксируем кадр…");
        guide.setVisibility(GONE);
        torch.setVisibility(GONE);
        finish.setContentDescription("Отмена");
        finish.setBackground(ripple(0xff29334c, 48));
        finishLabel.setText("Отмена");
        finishLabel.setTextColor(LIGHT);
        finishIcon.setVisibility(GONE);
        finishReady(true);
    }

    void showFrozen(Bitmap bitmap) {
        frozen.setImageBitmap(bitmap);
        frozen.setVisibility(VISIBLE);
        preview.setVisibility(INVISIBLE);
        hint.setText("Распознаём · " + bitmap.getWidth() + "×" + bitmap.getHeight());
    }
    void clearFrozen() { frozen.setImageDrawable(null); }
    void torchState(boolean on) {
        torch.setSelected(on);
        torch.setContentDescription(on ? "Выключить фонарь" : "Включить фонарь");
        torch.setBackground(ripple(on ? 0xff215ae4 : OVERLAY, 24));
    }

    private void finishReady(boolean ready) { finish.setEnabled(ready); finish.setAlpha(ready ? 1f : .45f); }

    private FrameLayout.LayoutParams atTop(int gravity, int width, int height) {
        FrameLayout.LayoutParams params = new FrameLayout.LayoutParams(width, height, Gravity.TOP | gravity);
        params.setMargins(dp(12), dp(8), dp(12), 0);
        return params;
    }

    private View iconButton(int kind, String title, Runnable click) {
        Icon icon = new Icon(getContext(), kind, LIGHT);
        icon.setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_YES);
        icon.setContentDescription(title);
        icon.setBackground(ripple(OVERLAY, 24));
        buttonAccessibility(icon);
        icon.setOnClickListener(v -> click.run());
        return icon;
    }

    private static void buttonAccessibility(View view) {
        view.setFocusable(true);
        view.setAccessibilityDelegate(new View.AccessibilityDelegate() {
            @Override public void onInitializeAccessibilityNodeInfo(View host, android.view.accessibility.AccessibilityNodeInfo info) {
                super.onInitializeAccessibilityNodeInfo(host, info);
                info.setClassName("android.widget.Button");
            }
        });
    }

    private TextView label(String value, int size, int color, boolean bold) {
        TextView text = new TextView(getContext());
        text.setText(value);
        text.setTextSize(size);
        text.setTextColor(color);
        text.setGravity(Gravity.CENTER);
        text.setIncludeFontPadding(false);
        if (bold) text.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        return text;
    }

    private int dp(int value) { return Math.round(value * getResources().getDisplayMetrics().density); }
    private GradientDrawable shape(int color, int radius) {
        GradientDrawable shape = new GradientDrawable();
        shape.setColor(color);
        shape.setCornerRadius(dp(radius));
        return shape;
    }
    private RippleDrawable ripple(int color, int radius) {
        return new RippleDrawable(ColorStateList.valueOf(0x3388aaff), shape(color, radius), null);
    }

    private final class Guide extends View {
        private final Paint stroke = new Paint(Paint.ANTI_ALIAS_FLAG);
        Guide(Context context) {
            super(context);
            stroke.setColor(LIGHT);
            stroke.setStyle(Paint.Style.STROKE);
            stroke.setStrokeWidth(dp(2));
            stroke.setStrokeCap(Paint.Cap.ROUND);
            stroke.setStrokeJoin(Paint.Join.ROUND);
            setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_NO);
        }
        @Override protected void onDraw(Canvas canvas) {
            float side = Math.min(getWidth() * .83f, getHeight() * .73f);
            float x = (getWidth() - side) / 2, y = (getHeight() - side) / 2;
            float arm = Math.min(dp(24), side / 4);
            Path corners = new Path();
            corners.moveTo(x, y + arm); corners.lineTo(x, y); corners.lineTo(x + arm, y);
            corners.moveTo(x + side - arm, y); corners.lineTo(x + side, y); corners.lineTo(x + side, y + arm);
            corners.moveTo(x + side, y + side - arm); corners.lineTo(x + side, y + side); corners.lineTo(x + side - arm, y + side);
            corners.moveTo(x + arm, y + side); corners.lineTo(x, y + side); corners.lineTo(x, y + side - arm);
            canvas.drawPath(corners, stroke);
        }
    }

    private final class Icon extends View {
        static final int CLOSE = 0, TORCH = 1, CHECK = 2;
        private final int kind;
        private final Paint stroke = new Paint(Paint.ANTI_ALIAS_FLAG);
        Icon(Context context, int kind, int color) {
            super(context);
            this.kind = kind;
            stroke.setColor(color);
            stroke.setStyle(Paint.Style.STROKE);
            stroke.setStrokeWidth(2);
            stroke.setStrokeCap(Paint.Cap.ROUND);
            stroke.setStrokeJoin(Paint.Join.ROUND);
            setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_NO);
        }
        @Override protected void onDraw(Canvas canvas) {
            float scale = dp(22) / 24f;
            canvas.save();
            canvas.translate(getWidth() / 2f, getHeight() / 2f);
            canvas.scale(scale, scale);
            if (kind == CLOSE) {
                canvas.drawLine(-6, -6, 6, 6, stroke);
                canvas.drawLine(-6, 6, 6, -6, stroke);
            } else {
                Path path = new Path();
                if (kind == CHECK) {
                    path.moveTo(-7, 0); path.lineTo(-2, 5); path.lineTo(7, -5);
                } else {
                    path.moveTo(1, -10); path.lineTo(-6, 2); path.lineTo(0, 2);
                    path.lineTo(-1, 10); path.lineTo(6, -2); path.lineTo(0, -2); path.close();
                }
                canvas.drawPath(path, stroke);
            }
            canvas.restore();
        }
    }
}
