import { globalShortcut, screen } from "electron";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
	captureHeldRecordingZoomFocus,
	captureRecordingHighlightMarker,
	captureRecordingZoomMarker,
	captureTypingCaret,
	endHeldRecordingZoom,
} from "../cursor/telemetry";
import { captureLinuxPortalZoomMarker, isLinuxPortalCaptureActive } from "./linuxPortal";
import { listenForWindowsRecordingZoom } from "./windowsZoomHotkeys";
import { setRecordingZoomShortcutActive } from "./zoomShortcut";

vi.mock("electron", () => ({
	globalShortcut: { register: vi.fn(), unregister: vi.fn() },
	screen: { screenToDipPoint: vi.fn() },
}));
vi.mock("../cursor/telemetry", () => ({
	captureRecordingZoomMarker: vi.fn(),
	captureRecordingHighlightMarker: vi.fn(),
	captureHeldRecordingZoomFocus: vi.fn(),
	captureTypingCaret: vi.fn(),
	endHeldRecordingZoom: vi.fn(),
}));
vi.mock("./linuxPortal", () => ({
	captureLinuxPortalZoomMarker: vi.fn(),
	isLinuxPortalCaptureActive: vi.fn(),
}));
vi.mock("./windowsZoomHotkeys", () => ({ listenForWindowsRecordingZoom: vi.fn() }));

beforeEach(() => {
	vi.mocked(globalShortcut.register).mockReturnValue(true);
	vi.mocked(listenForWindowsRecordingZoom).mockReturnValue(vi.fn());
});

it.runIf(process.platform === "win32")(
	"starts at the pointer, follows caret updates until release, and removes the listener on Stop",
	() => {
		const cleanup = vi.fn();
		vi.mocked(listenForWindowsRecordingZoom).mockReturnValue(cleanup);
		vi.mocked(screen.screenToDipPoint).mockReturnValue({ x: 400, y: 250 });
		vi.mocked(captureRecordingZoomMarker).mockReturnValue(true);
		setRecordingZoomShortcutActive(true);
		setRecordingZoomShortcutActive(true);
		expect(listenForWindowsRecordingZoom).toHaveBeenCalledOnce();
		const onInput = vi.mocked(listenForWindowsRecordingZoom).mock.calls[0][0];
		onInput({ kind: "typing", timeMs: 900, cursor: { x: 595, y: 370 } });
		expect(captureTypingCaret).toHaveBeenCalledExactlyOnceWith(900, { x: 400, y: 250 });
		onInput({
			kind: "start",
			hold: 1000,
			timeMs: 1000,
			cursor: { x: 600, y: 375 },
			follow: "caret",
		});
		expect(screen.screenToDipPoint).toHaveBeenCalledWith({ x: 600, y: 375 });
		expect(captureRecordingZoomMarker).toHaveBeenCalledWith(1000, { x: 400, y: 250 }, "caret");
		onInput({ kind: "focus", hold: 1000, timeMs: 1450, cursor: { x: 601, y: 376 } });
		onInput({ kind: "end", hold: 1000, timeMs: 5500 });
		onInput({ kind: "focus", hold: 1000, timeMs: 5550, cursor: { x: 610, y: 387 } });
		expect(captureHeldRecordingZoomFocus).toHaveBeenCalledExactlyOnceWith(1450, {
			x: 400,
			y: 250,
		});
		expect(endHeldRecordingZoom).toHaveBeenCalledExactlyOnceWith(5500);
		onInput({
			kind: "start",
			hold: 6000,
			timeMs: 6000,
			cursor: { x: 650, y: 460 },
			follow: "pointer",
		});
		expect(captureRecordingZoomMarker).toHaveBeenLastCalledWith(
			6000,
			{ x: 400, y: 250 },
			"pointer",
		);
		onInput({ kind: "end", hold: 6000, timeMs: 8100 });
		expect(endHeldRecordingZoom).toHaveBeenLastCalledWith(8100);
		setRecordingZoomShortcutActive(false);
		expect(cleanup).toHaveBeenCalledOnce();
	},
);

afterEach(() => {
	setRecordingZoomShortcutActive(false);
	vi.restoreAllMocks();
	vi.clearAllMocks();
});

function onShortcut(accelerator: string) {
	return vi.mocked(globalShortcut.register).mock.calls.find(([key]) => key === accelerator)![1];
}

it("uses the Wayland helper to mark zooms during portal recording", () => {
	vi.mocked(isLinuxPortalCaptureActive).mockReturnValue(true);
	setRecordingZoomShortcutActive(true);

	onShortcut("CommandOrControl+Alt+Z")();

	expect(captureLinuxPortalZoomMarker).toHaveBeenCalledOnce();
	expect(captureRecordingZoomMarker).not.toHaveBeenCalled();
});

it("keeps the existing telemetry and cooldown for other recorders", () => {
	vi.mocked(isLinuxPortalCaptureActive).mockReturnValue(false);
	vi.mocked(captureRecordingZoomMarker).mockReturnValue(true);
	const clock = vi.spyOn(Date, "now").mockReturnValue(1000);
	setRecordingZoomShortcutActive(true);
	const onPress = onShortcut("CommandOrControl+Alt+Z");

	onPress();
	clock.mockReturnValue(1250);
	onPress();
	clock.mockReturnValue(1500);
	onPress();

	expect(captureLinuxPortalZoomMarker).not.toHaveBeenCalled();
	expect(vi.mocked(captureRecordingZoomMarker).mock.calls).toEqual([[1000], [1500]]);
});

it("captures a highlight mark independently of zoom and ignores key repeat", () => {
	vi.mocked(isLinuxPortalCaptureActive).mockReturnValue(false);
	vi.mocked(captureRecordingHighlightMarker).mockReturnValue(true);
	const clock = vi.spyOn(Date, "now").mockReturnValue(1000);
	setRecordingZoomShortcutActive(true);
	const onPress = onShortcut("CommandOrControl+Alt+Shift+H");
	onPress();
	clock.mockReturnValue(1150);
	onPress();
	expect(captureRecordingHighlightMarker).toHaveBeenCalledExactlyOnceWith(1000);
	expect(captureRecordingZoomMarker).not.toHaveBeenCalled();
});
