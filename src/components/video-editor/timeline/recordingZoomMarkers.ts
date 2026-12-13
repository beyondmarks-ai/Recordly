import type { RecordingZoomMarker } from "@/shared/recordingZoom";

export type { RecordingZoomMarker } from "@/shared/recordingZoom";

export function buildManualRecordingZoomRegions(markers: RecordingZoomMarker[], totalMs: number) {
	const ordered = markers
		.filter(
			({ timeMs, cx, cy, typingCaret, highlightMark }) =>
				!typingCaret &&
				!highlightMark &&
				Number.isFinite(timeMs) &&
				timeMs >= 0 &&
				Number.isFinite(cx) &&
				Number.isFinite(cy),
		)
		.map((marker) => ({ ...marker, timeMs: Math.round(marker.timeMs) }))
		.filter(({ timeMs }) => timeMs < totalMs)
		.sort((a, b) => a.timeMs - b.timeMs);
	return ordered.flatMap((marker, index) => {
		const start = marker.timeMs;
		const hold = marker.zoomHold;
		const end = Math.min(
			hold ? (hold.endMs ?? totalMs) : start + 1000,
			totalMs,
			ordered[index + 1]?.timeMs ?? totalMs,
		);
		return end > start
			? [
					{
						start,
						end,
						focus: { cx: marker.cx, cy: marker.cy },
						...(hold ? { focusPath: hold.focusPath } : {}),
					},
				]
			: [];
	});
}
