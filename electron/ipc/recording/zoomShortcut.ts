import { globalShortcut, screen } from "electron";
import {
	captureHeldRecordingZoomFocus,
	captureRecordingZoomMarker,
	endHeldRecordingZoom,
} from "../cursor/telemetry";
import { captureLinuxPortalZoomMarker, isLinuxPortalCaptureActive } from "./linuxPortal";
import { listenForWindowsRecordingZoom } from "./windowsZoomHotkeys";

const accelerator = "CommandOrControl+Alt+Z";
let registered = false;
let stopWindowsZoom: (() => void) | undefined;
let windowsZoomHold: number | undefined;
let lastMarkerAt = Number.NEGATIVE_INFINITY;

export function setRecordingZoomShortcutActive(active: boolean) {
	if (!active) {
		stopWindowsZoom?.();
		stopWindowsZoom = undefined;
		windowsZoomHold = undefined;
		if (registered) globalShortcut.unregister(accelerator);
		registered = false;
		lastMarkerAt = Number.NEGATIVE_INFINITY;
		return;
	}
	if (process.platform === "win32" && !stopWindowsZoom) {
		stopWindowsZoom = listenForWindowsRecordingZoom((event) => {
			if (event.kind === "start") {
				windowsZoomHold = captureRecordingZoomMarker(
					event.timeMs,
					screen.screenToDipPoint(event.cursor),
					event.follow,
				)
					? event.hold
					: undefined;
			} else if (windowsZoomHold === event.hold) {
				if (event.kind === "focus") {
					captureHeldRecordingZoomFocus(
						event.timeMs,
						screen.screenToDipPoint(event.cursor),
					);
				} else {
					endHeldRecordingZoom(event.timeMs);
					windowsZoomHold = undefined;
				}
			}
		});
	}
	if (registered) return;

	try {
		registered = globalShortcut.register(accelerator, () => {
			if (isLinuxPortalCaptureActive()) {
				void captureLinuxPortalZoomMarker();
				return;
			}
			const now = Date.now();
			if (now - lastMarkerAt >= 500 && captureRecordingZoomMarker(now)) {
				lastMarkerAt = now;
			}
		});
		if (!registered) console.warn(`Could not register recording zoom shortcut ${accelerator}.`);
	} catch (error) {
		console.warn(`Could not register recording zoom shortcut ${accelerator}:`, error);
	}
}
