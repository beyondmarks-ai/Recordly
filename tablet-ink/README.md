# Tablet pen on Windows

## Install or upgrade on Windows x64

Run `Recordly-Tablet-Setup-…-x64.exe`. This installer uses the same Windows installation identity as the direct-download desktop version of Recordly. Use the current-user or all-users choice that matches your original installation. The installer keeps the Recordly profile and projects on that PC. Install future Tablet Pen builds by running their newer installers.

On a new PC, install the [spacedesk Windows DRIVER](https://www.spacedesk.net/). Plug in the unlocked tablet and open **Set up Recordly Tablet Pen** from the Windows Start menu. Allow USB debugging for this computer on the tablet. The setup installs the companion APK and configures USB startup. It downloads Android platform-tools and the video tools for writing when they are needed. In spacedesk Viewer, set automatic connection to the new PC's local network address, which setup displays. Tap **Recordly Tablet Pen** on Android and allow it to draw over other apps if prompted. Pen color, size and eraser settings are stored on the tablet.

For your own build, create the Android APK as described below, stage Recordly's Windows native dependencies and pinned FFmpeg, build the Electron application, then run `npx electron-builder --config tablet-ink/electron-builder.windows.cjs --win nsis --x64 --publish never`. The installer is written to `release-tablet`.

## Use the tablet

Plug in the authorized tablet while signed in to Windows. The Windows startup shortcut runs `Watch-TabletUsb.ps1`, which opens **Recordly Tablet Pen** on the paired tablet, waits for its spacedesk display, and opens Recordly with **Tablet pen** enabled. You can also open **Recordly Tablet Pen** from the tablet launcher. The watcher keeps the laptop and tablet in **Duplicate** mode when those are the only two displays.

The tablet and laptop use the same local network for the spacedesk picture. Configure the viewer's **Connection** settings to connect automatically to the laptop's local IP address. USB triggers startup and carries pen strokes and clear commands. Allow USB debugging for this laptop and allow **Recordly Tablet Pen** to display over other apps during first-time setup.

Use **Browse** to interact with the mirrored Windows apps and **Draw** to write. Tap **Size** and release the slider to apply the pen thickness. Open **Eraser** and choose **Whole stroke** or **Partial**. Hold the S Pen side button and move the tip over the ink you want to erase. Tap **Clear** to erase all ink. Pausing a recording clears the ink on both screens. The video retains the earlier writing and resumes with the cleared screen.

Hold **Caps Lock** while recording to keep an editable zoom active in the video until you release the key. The zoom starts at the mouse and follows the text caret in apps that expose its position. Recordly keeps the original capitalization state while the shortcut is active.

Hold **left Alt** while recording to follow the mouse pointer. Release the key to ease back to the full view over half a second.

The tablet draws locally and sends normalized stroke coordinates and colors through USB debugging. Recordly captures the Windows display with its native capture helper and adds the timed pen strokes to the video during finalization. The video keeps the display's captured resolution and uses Recordly's usual microphone and export settings. Ink adds a final encoding pass before the editor opens. With multiple extended displays, select the entire tablet display before enabling Tablet pen.

For a development checkout, run `npm run dev` to start Recordly. The receiver finds `adb.exe` in Android SDK platform-tools or on `PATH`. Set `RECORDLY_ADB_PATH` when it is installed elsewhere. Tablet pen finalization uses FFmpeg with the `ass` filter and the `libx264` encoder.

Build the Android companion with `powershell -File .\tablet-ink\android\build.ps1 -Jdk <JDK folder>` using JDK 17 and Android SDK Platform 36 with build-tools 36.0.0. Install `tablet-ink\android\Recordly Tablet Pen.apk` with `adb install -r`. For another Windows profile, add a Startup shortcut that launches the watcher with `-Serial` set to the tablet's USB serial and `-RecordlyShortcut` set to the Recordly shortcut that passes `--tablet-pen`.
