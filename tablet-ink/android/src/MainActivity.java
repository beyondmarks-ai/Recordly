package local.tab.chromeink;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.provider.Settings;
import android.view.View;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

public class MainActivity extends Activity {
    private static final String VIEWER_PACKAGE = "ph.spacedesk.beta";
    private TextView status;
    private Button permission;
    private boolean launched;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        int margin = Math.round(24 * getResources().getDisplayMetrics().density);
        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        layout.setPadding(margin, margin, margin, margin);
        status = new TextView(this);
        status.setTextSize(18);
        layout.addView(status);
        permission = new Button(this);
        permission.setAllCaps(false);
        permission.setText("Allow Tablet Pen over other apps");
        permission.setOnClickListener(view -> startActivity(new Intent(
                Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:" + getPackageName()))));
        layout.addView(permission);
        setContentView(layout);
    }

    @Override protected void onResume() {
        super.onResume();
        if (!Settings.canDrawOverlays(this)) {
            status.setText("Allow the pen toolbar to appear over your Windows display.");
            return;
        }
        permission.setVisibility(View.GONE);
        if (launched) return;
        Intent viewer = getPackageManager().getLaunchIntentForPackage(VIEWER_PACKAGE);
        if (viewer == null) {
            status.setText("Install spacedesk to open your Windows display.");
            return;
        }
        launched = true;
        startForegroundService(new Intent(this, InkOverlay.class));
        startActivity(viewer);
        finish();
    }
}
