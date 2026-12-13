export type ZoomFocusSample = { offsetMs: number; cx: number; cy: number };

export type ZoomHold = { endMs?: number; focusPath: ZoomFocusSample[] };

export type RecordingZoomMarker = {
	timeMs: number;
	cx: number;
	cy: number;
	zoomHold?: ZoomHold;
	typingCaret?: true;
	highlightMark?: true;
};

function finite(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value);
}

export function normalizeZoomFocusPath(value: unknown): ZoomFocusSample[] | undefined {
	if (!Array.isArray(value)) return undefined;
	return value
		.flatMap((point: Partial<ZoomFocusSample> | null) => {
			if (!point || !finite(point.offsetMs) || !finite(point.cx) || !finite(point.cy))
				return [];
			return [
				{
					offsetMs: Math.max(0, point.offsetMs),
					cx: Math.max(0, Math.min(1, point.cx)),
					cy: Math.max(0, Math.min(1, point.cy)),
				},
			];
		})
		.sort((a, b) => a.offsetMs - b.offsetMs);
}
