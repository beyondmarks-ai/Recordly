import { globalShortcut, screen } from "electron";
import {
	captureHeldRecordingZoomFocus,
	captureRecordingHighlightMarker,
	captureRecordingZoomMarker,
	captureTypingCaret,
	endHeldRecordingZoom,
} from "../cursor/telemetry";
import { captureLinuxPortalZoomMarker, isLinuxPortalCaptureActive } from "./linuxPortal";
import { listenForWindowsRecordingZoom } from "./windowsZoomHotkeys";

const accelerator = "CommandOrControl+Alt+Z";
const highlightAccelerator = "CommandOrControl+Alt+Shift+H";
let registered = false;
let highlightRegistered = false;
let stopWindowsZoom: (() => void) | undefined;
let windowsZoomHold: number | undefined;
let lastMarkerAt = Number.NEGATIVE_INFINITY;
let lastHighlightAt = Number.NEGATIVE_INFINITY;

export function setRecordingZoomShortcutActive(active: boolean) {
	if (!active) {
		stopWindowsZoom?.();
		stopWindowsZoom = undefined;
		windowsZoomHold = undefined;
		if (registered) globalShortcut.unregister(accelerator);
		if (highlightRegistered) globalShortcut.unregister(highlightAccelerator);
		registered = false;
		highlightRegistered = false;
		lastMarkerAt = Number.NEGATIVE_INFINITY;
		lastHighlightAt = Number.NEGATIVE_INFINITY;
		return;
	}
	if (process.platform === "win32" && !stopWindowsZoom) {
		stopWindowsZoom = listenForWindowsRecordingZoom((event) => {
			if (event.kind === "typing") {
				captureTypingCaret(event.timeMs, screen.screenToDipPoint(event.cursor));
			} else if (event.kind === "start") {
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
	if (!highlightRegistered) {
		try {
			highlightRegistered = globalShortcut.register(highlightAccelerator, () => {
				const now = Date.now();
				if (now - lastHighlightAt < 500) return;
				if (isLinuxPortalCaptureActive()) {
					lastHighlightAt = now;
					void captureLinuxPortalZoomMarker(true);
				} else if (captureRecordingHighlightMarker(now)) lastHighlightAt = now;
			});
			if (!highlightRegistered)
				console.warn(
					`Could not register recording highlight shortcut ${highlightAccelerator}.`,
				);
		} catch (error) {
			console.warn("Could not register the recording highlight shortcut:", error);
		}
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
