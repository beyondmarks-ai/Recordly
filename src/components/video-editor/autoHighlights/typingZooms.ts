import type { AutoHighlightSuggestion } from "@/shared/autoHighlights";
import type { RecordingZoomMarker, ZoomFocusSample } from "@/shared/recordingZoom";
import type { AnnotationRegion, ClipRegion, CropRegion, ZoomFocus, ZoomRegion } from "../types";
import { getClipSourceEndMs, getClipSourceStartMs, getSafeClipSpeed } from "../types";
import type { Sample } from "./frames";

export type GeneratedTypingZoom = Pick<ZoomRegion, "startMs" | "endMs" | "focus"> & {
	focusPath: ZoomFocusSample[];
};

export type TypingRun = GeneratedTypingZoom & { clipId: string };
type Caret = ZoomFocus & { timeMs: number };
type TimeRange = Pick<ZoomRegion, "startMs" | "endMs">;

const TYPING_PAUSE_MS = 1250;

function insideCrop(point: ZoomFocus, crop: CropRegion) {
	return (
		point.cx >= crop.x &&
		point.cx <= crop.x + crop.width &&
		point.cy >= crop.y &&
		point.cy <= crop.y + crop.height
	);
}

function isMasked(point: Caret, crop: CropRegion, masks: AnnotationRegion[]) {
	const x = (100 * (point.cx - crop.x)) / crop.width;
	const y = (100 * (point.cy - crop.y)) / crop.height;
	return masks.some(
		(mask) =>
			point.timeMs >= mask.startMs &&
			point.timeMs <= mask.endMs &&
			x >= mask.position.x &&
			x <= mask.position.x + mask.size.width &&
			y >= mask.position.y &&
			y <= mask.position.y + mask.size.height,
	);
}

function zoomFromPoints(points: Caret[], startMs: number, endMs: number): GeneratedTypingZoom {
	const { cx, cy } = points[0];
	return {
		startMs,
		endMs,
		focus: { cx, cy },
		focusPath: points.map(({ timeMs, cx, cy }) => ({ offsetMs: timeMs - startMs, cx, cy })),
	};
}

export function getRecordedTypingRuns(
	markers: RecordingZoomMarker[],
	clips: ClipRegion[],
	durationMs: number,
	crop: CropRegion,
	masks: AnnotationRegion[],
): TypingRun[] {
	const typing = markers
		.filter((marker) => marker.typingCaret)
		.sort((a, b) => a.timeMs - b.timeMs);
	const runs: TypingRun[] = [];
	const sequence = clips.length
		? clips
		: [{ id: "source", startMs: 0, endMs: durationMs, speed: 1 }];
	for (const clip of sequence) {
		const start = getClipSourceStartMs(clip);
		const end = getClipSourceEndMs(clip);
		const speed = getSafeClipSpeed(clip);
		let points: Caret[] = [];
		const finish = (limit = clip.endMs) => {
			if (points.length > 1) {
				const first = points[0].timeMs;
				const last = points[points.length - 1].timeMs;
				if (last - first >= 70)
					runs.push({
						clipId: clip.id,
						...zoomFromPoints(points, first, Math.min(limit, last + 650)),
					});
			}
			points = [];
		};
		for (const marker of typing) {
			if (marker.timeMs < start || marker.timeMs >= end) continue;
			const point = {
				...marker,
				timeMs: Math.round(clip.startMs + (marker.timeMs - start) / speed),
			};
			const previous = points[points.length - 1];
			if (!insideCrop(point, crop) || isMasked(point, crop, masks)) {
				finish(point.timeMs);
				continue;
			}
			if (
				previous &&
				(point.timeMs - previous.timeMs > 850 ||
					Math.abs(point.cy - previous.cy) > crop.height * 0.18)
			)
				finish(point.timeMs);
			if (points[points.length - 1]?.timeMs !== point.timeMs) points.push(point);
		}
		finish();
	}
	return runs;
}

export function typingCue(sample: Sample, runs: TypingRun[], crop: CropRegion) {
	const run = runs.find(
		(item) =>
			item.clipId === sample.clipId &&
			item.startMs < sample.endMs &&
			item.endMs > sample.startMs,
	);
	if (!run) return "";
	const offset = sample.timeMs - run.startMs;
	const point = run.focusPath.reduce((closest, next) =>
		Math.abs(next.offsetMs - offset) < Math.abs(closest.offsetMs - offset) ? next : closest,
	);
	const x = Math.round(((point.cx - crop.x) / crop.width) * 1000);
	const y = Math.round(((point.cy - crop.y) / crop.height) * 1000);
	return `Typing caret x=${x}, y=${y}`;
}

export function resolveTypingZooms(
	suggestion: Extract<AutoHighlightSuggestion, { kind: "typing-zoom" }>,
	samples: Sample[],
	runs: TypingRun[],
	crop: CropRegion,
	masks: AnnotationRegion[],
): TypingRun[] {
	const anchor = samples[suggestion.anchorFrame];
	const start = samples[suggestion.startFrame].startMs;
	const end = samples[suggestion.endFrame].endMs;
	const recorded = runs.filter(
		(run) => run.clipId === anchor.clipId && run.startMs < end && run.endMs > start,
	);
	if (recorded.length) return recorded;

	// For recordings without caret telemetry, use only consecutive visible positions from Gemini.
	const segments: { frame: number; point: Caret }[][] = [];
	let segment: (typeof segments)[number] = [];
	for (const { frame, cx, cy } of suggestion.focusFrames) {
		const sample = samples[frame];
		if (sample.clipId !== anchor.clipId) continue;
		const point = {
			cx: crop.x + cx * crop.width,
			cy: crop.y + cy * crop.height,
			timeMs: sample.timeMs,
		};
		if (isMasked(point, crop, masks)) continue;
		const previous = segment[segment.length - 1];
		if (
			previous &&
			(samples
				.slice(previous.frame + 1, frame)
				.some(
					(between) =>
						between.clipId !== anchor.clipId ||
						(between.startMs !== samples[previous.frame].startMs &&
							between.startMs !== sample.startMs),
				) ||
				Math.abs(point.cy - previous.point.cy) > crop.height * 0.18)
		) {
			segments.push(segment);
			segment = [];
		}
		segment.push({ frame, point });
	}
	segments.push(segment);
	return segments
		.filter((items) => items.length > 1)
		.map((items) => {
			const first = items[0];
			const last = items[items.length - 1];
			return {
				clipId: anchor.clipId,
				...zoomFromPoints(
					items.map(({ point }) => point),
					samples[first.frame].startMs,
					samples[last.frame].endMs,
				),
			};
		});
}

export function joinNearbyTypingZooms(
	runs: TypingRun[],
	crop: CropRegion,
	barriers: readonly TimeRange[],
): GeneratedTypingZoom[] {
	const result: TypingRun[] = [];
	for (const next of [...runs].sort((a, b) => a.startMs - b.startMs || b.endMs - a.endMs)) {
		const previous = result[result.length - 1];
		if (!previous) {
			result.push(next);
			continue;
		}
		const gap = next.startMs - previous.endMs;
		const from = previous.focusPath[previous.focusPath.length - 1];
		const sameTypingArea =
			previous.clipId === next.clipId &&
			Math.abs(from.cx - next.focus.cx) <= crop.width * 0.4 &&
			Math.abs(from.cy - next.focus.cy) <= crop.height * 0.12;
		const blocked =
			gap > 0 &&
			barriers.some((range) => range.startMs < next.startMs && range.endMs > previous.endMs);
		if (gap > TYPING_PAUSE_MS || !sameTypingArea || blocked) {
			if (gap >= 0) result.push(next);
			continue;
		}
		if (next.endMs <= previous.endMs) continue;
		const offset = next.startMs - previous.startMs;
		const continuation = next.focusPath
			.map((point) => ({ ...point, offsetMs: point.offsetMs + offset }))
			.filter((point) => point.offsetMs > from.offsetMs);
		const to = continuation[0];
		const path = [...previous.focusPath];
		if (to && gap >= 0) {
			// Hold the previous caret through the pause, then pan into the next line.
			const start = Math.max(from.offsetMs, to.offsetMs - 240);
			path.push(
				{
					offsetMs: start + (to.offsetMs - start) / 3,
					cx: (2 * from.cx + to.cx) / 3,
					cy: (2 * from.cy + to.cy) / 3,
				},
				{
					offsetMs: start + (2 * (to.offsetMs - start)) / 3,
					cx: (from.cx + 2 * to.cx) / 3,
					cy: (from.cy + 2 * to.cy) / 3,
				},
			);
		}
		result[result.length - 1] = {
			...previous,
			endMs: next.endMs,
			focusPath: [...path, ...continuation],
		};
	}
	return result.map(({ clipId: _clipId, ...zoom }) => zoom);
}
