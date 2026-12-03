package local.tab.chromeink;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.graphics.PixelFormat;
import android.graphics.drawable.GradientDrawable;
import android.os.IBinder;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.view.Gravity;
import android.view.View;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.SeekBar;
import android.widget.TextView;

public class InkOverlay extends Service {
    private static final String ARM_DRAW = "local.tab.chromeink.ARM_DRAW";
    private static final String STOP = "local.tab.chromeink.STOP";
    private static final int[] COLORS = {0xffed343b, 0xffff754c, 0xfff5c542, 0xff42b983,
            0xff3590f3, 0xff9d5bec, 0xff18181b, 0xfffafafa};
    private static final String[] COLOR_NAMES = {"Red", "Coral", "Yellow", "Green", "Blue", "Purple", "Black", "White"};
    private static final int[] LEGACY_SIZES = {3, 5, 7};
    private static final int MAX_PEN_SIZE = 24;

    private WindowManager windows;
    private WindowManager.LayoutParams inkLayout;
    private InkView ink;
    private InkRelay relay;
    private LinearLayout toolbar;
    private View expandedControl;
    private Button mode;
    private SharedPreferences preferences;
    private int colorIndex;
    private int penSize;
    private boolean drawing = true;
    private boolean listening;
    private final BroadcastReceiver drawReceiver = new BroadcastReceiver() {
        @Override public void onReceive(Context context, Intent intent) {
            if (ARM_DRAW.equals(intent.getAction()) && ink != null) setDrawing(true);
        }
    };

    @Override public IBinder onBind(Intent intent) { return null; }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && STOP.equals(intent.getAction())) {
            stopSelf();
            return START_NOT_STICKY;
        }
        startForeground(1, notification());
        if (!Settings.canDrawOverlays(this)) {
            stopSelf();
            return START_NOT_STICKY;
        }
        try {
            if (ink == null) {
                showOverlay();
                setRelay();
                setDrawing(false);
                IntentFilter filter = new IntentFilter(ARM_DRAW);
                if (Build.VERSION.SDK_INT >= 33) {
                    registerReceiver(drawReceiver, filter, "android.permission.DUMP", null, Context.RECEIVER_EXPORTED);
                } else {
                    registerReceiver(drawReceiver, filter, "android.permission.DUMP", null);
                }
                listening = true;
            }
        } catch (WindowManager.BadTokenException | SecurityException e) {
            stopSelf();
        }
        return START_NOT_STICKY;
    }

    private Notification notification() {
        NotificationManager manager = getSystemService(NotificationManager.class);
        manager.createNotificationChannel(new NotificationChannel("ink", "Chrome Ink", NotificationManager.IMPORTANCE_LOW));
        Intent stop = new Intent(this, InkOverlay.class).setAction(STOP);
        PendingIntent stopAction = PendingIntent.getService(this, 0, stop, PendingIntent.FLAG_IMMUTABLE);
        return new Notification.Builder(this, "ink")
                .setSmallIcon(android.R.drawable.ic_menu_edit)
                .setContentTitle("Recordly Tablet Pen is active")
                .setOngoing(true)
                .addAction(new Notification.Action.Builder(null, "Close", stopAction).build())
                .build();
    }

    private void showOverlay() {
        windows = getSystemService(WindowManager.class);
        preferences = getSharedPreferences("pen", MODE_PRIVATE);
        colorIndex = preferences.getInt("color", 0);
        int legacyIndex = Math.max(0, Math.min(LEGACY_SIZES.length - 1, preferences.getInt("width", 0)));
        penSize = Math.max(1, Math.min(MAX_PEN_SIZE, preferences.getInt("penSize", LEGACY_SIZES[legacyIndex])));
        ink = new InkView(this);
        updatePen();
        ink.setPartialEraser(preferences.getBoolean("partialEraser", false));

        inkLayout = overlayLayout(WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.MATCH_PARENT);
        windows.addView(ink, inkLayout);

        toolbar = new LinearLayout(this);
        toolbar.setOrientation(LinearLayout.VERTICAL);
        toolbar.setPadding(dp(5), dp(4), dp(5), dp(4));
        toolbar.setBackground(rounded(0xff24242a, dp(14)));
        LinearLayout actions = new LinearLayout(this);
        mode = button("Browse", actions);
        mode.setOnClickListener(view -> setDrawing(!drawing));
        Button size = button("Size " + penSize, actions);
        Button eraser = button("Eraser", actions);
        button("Clear", actions).setOnClickListener(view -> ink.clear());
        button("Close", actions).setOnClickListener(view -> stopSelf());
        toolbar.addView(actions);

        LinearLayout palette = new LinearLayout(this);
        palette.setGravity(Gravity.CENTER);
        for (int i = 0; i < COLORS.length; i++) {
            final int index = i;
            View swatch = new View(this);
            swatch.setContentDescription(COLOR_NAMES[i]);
            swatch.setFocusable(true);
            LinearLayout.LayoutParams cell = new LinearLayout.LayoutParams(dp(30), dp(30));
            cell.setMargins(dp(2), dp(4), dp(2), dp(3));
            palette.addView(swatch, cell);
            swatch.setOnClickListener(view -> {
                colorIndex = index;
                updatePen();
                preferences.edit().putInt("color", colorIndex).apply();
                updatePalette(palette);
            });
        }
        updatePalette(palette);
        toolbar.addView(palette);
        addSizeControl(size);
        addEraserControl(eraser);

        WindowManager.LayoutParams tools = overlayLayout(WindowManager.LayoutParams.WRAP_CONTENT, WindowManager.LayoutParams.WRAP_CONTENT);
        tools.gravity = Gravity.TOP | Gravity.RIGHT;
        tools.x = dp(10);
        tools.y = dp(8);
        windows.addView(toolbar, tools);
    }

    private void addSizeControl(Button button) {
        LinearLayout controls = new LinearLayout(this);
        controls.setGravity(Gravity.CENTER_VERTICAL);
        controls.setPadding(dp(8), dp(4), dp(8), dp(4));
        TextView marker = new TextView(this);
        marker.setGravity(Gravity.CENTER);
        marker.setTextColor(Color.WHITE);
        marker.setText("" + penSize);
        SeekBar slider = new SeekBar(this);
        slider.setContentDescription("Pen size");
        slider.setMax(MAX_PEN_SIZE - 1);
        slider.setProgress(penSize - 1);
        slider.setOnSeekBarChangeListener(new SeekBar.OnSeekBarChangeListener() {
            private boolean dragging;

            @Override public void onStartTrackingTouch(SeekBar bar) { dragging = true; }

            @Override public void onStopTrackingTouch(SeekBar bar) {
                dragging = false;
                commitSize(bar.getProgress() + 1);
                showControl(null);
            }

            @Override public void onProgressChanged(SeekBar bar, int progress, boolean fromUser) {
                marker.setText(String.valueOf(progress + 1));
                if (fromUser && !dragging) commitSize(progress + 1);
            }

            private void commitSize(int size) {
                if (size == penSize) return;
                penSize = size;
                button.setText("Size " + size);
                updatePen();
                preferences.edit().putInt("penSize", size).apply();
            }
        });
        controls.addView(slider, new LinearLayout.LayoutParams(0, dp(38), 1));
        controls.addView(marker, new LinearLayout.LayoutParams(dp(28), dp(38)));
        controls.setVisibility(View.GONE);
        toolbar.addView(controls, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));
        button.setOnClickListener(view -> showControl(expandedControl == controls ? null : controls));
    }

    private void addEraserControl(Button button) {
        LinearLayout controls = new LinearLayout(this);
        controls.setGravity(Gravity.CENTER_VERTICAL);
        Button whole = button("Whole stroke", controls);
        Button partial = button("Partial", controls);
        whole.setLayoutParams(new LinearLayout.LayoutParams(0, dp(45), 1));
        partial.setLayoutParams(new LinearLayout.LayoutParams(0, dp(45), 1));
        java.util.function.Consumer<Boolean> select = isPartial -> {
            ink.setPartialEraser(isPartial);
            if (preferences.getBoolean("partialEraser", false) != isPartial) {
                preferences.edit().putBoolean("partialEraser", isPartial).apply();
            }
            showControl(null);
        };
        whole.setOnClickListener(view -> select.accept(false));
        partial.setOnClickListener(view -> select.accept(true));
        controls.setVisibility(View.GONE);
        toolbar.addView(controls);
        button.setOnClickListener(view -> {
            boolean isPartial = preferences.getBoolean("partialEraser", false);
            whole.setBackgroundTintList(android.content.res.ColorStateList.valueOf(isPartial ? 0xff41414b : 0xff55658e));
            partial.setBackgroundTintList(android.content.res.ColorStateList.valueOf(isPartial ? 0xff55658e : 0xff41414b));
            showControl(expandedControl == controls ? null : controls);
        });
    }

    private void showControl(View control) {
        if (control != null) ink.finishStroke();
        if (expandedControl != null) expandedControl.setVisibility(View.GONE);
        expandedControl = control;
        if (control != null) control.setVisibility(View.VISIBLE);
    }

    private void setDrawing(boolean enabled) {
        drawing = enabled;
        mode.setText(drawing ? "Browse" : "Draw");
        ink.finishStroke();
        if (drawing) {
            inkLayout.flags &= ~WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE;
            inkLayout.alpha = 1f;
        } else {
            inkLayout.flags |= WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE;
            // Android permits touch-through below the obscuring-opacity threshold.
            inkLayout.alpha = 0.75f;
        }
        windows.updateViewLayout(ink, inkLayout);
    }

    private void setRelay() {
        Handler ui = new Handler(Looper.getMainLooper());
        relay = new InkRelay(id -> ui.post(() -> {
            if (relay != null && ink.isAttachedToWindow()) ink.clear(id);
        }));
        ink.setRelay(relay);
    }

    private void updatePalette(LinearLayout palette) {
        for (int i = 0; i < palette.getChildCount(); i++) {
            View swatch = palette.getChildAt(i);
            GradientDrawable background = rounded(COLORS[i], dp(16));
            background.setStroke(dp(i == colorIndex ? 3 : 1), i == colorIndex ? Color.WHITE : 0xff747480);
            swatch.setBackground(background);
            swatch.setSelected(i == colorIndex);
        }
    }

    private void updatePen() {
        ink.setPen(COLORS[colorIndex], penSize * getResources().getDisplayMetrics().density);
    }

    private Button button(String text, LinearLayout row) {
        Button button = new Button(this);
        button.setAllCaps(false);
        button.setText(text);
        button.setTextSize(14);
        button.setTextColor(Color.WHITE);
        button.setMinWidth(0);
        button.setPadding(dp(4), 0, dp(4), 0);
        button.setBackgroundTintList(android.content.res.ColorStateList.valueOf(0xff41414b));
        row.addView(button, new LinearLayout.LayoutParams(dp(60), dp(45)));
        return button;
    }

    private GradientDrawable rounded(int color, int radius) {
        GradientDrawable background = new GradientDrawable();
        background.setColor(color);
        background.setCornerRadius(radius);
        return background;
    }

    private WindowManager.LayoutParams overlayLayout(int width, int height) {
        return new WindowManager.LayoutParams(width, height, WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL,
                PixelFormat.TRANSLUCENT);
    }

    private int dp(float value) { return Math.round(value * getResources().getDisplayMetrics().density); }

    @Override public void onDestroy() {
        if (listening) unregisterReceiver(drawReceiver);
        if (relay != null) relay.close();
        if (toolbar != null && toolbar.isAttachedToWindow()) windows.removeViewImmediate(toolbar);
        if (ink != null && ink.isAttachedToWindow()) windows.removeViewImmediate(ink);
        super.onDestroy();
    }
}
