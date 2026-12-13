import { DEFAULT_ZOOM_BLOCK_DURATION_MS } from "../timeline/core/constants";
import { buildInteractionZoomSuggestions } from "../timeline/zoomSuggestionUtils";
import {
	type ClipRegion,
	type CropRegion,
	type CursorTelemetryPoint,
	DEFAULT_AUTO_ZOOM_DEPTH,
	type ZoomRegion,
} from "../types";
import { joinNearbyTypingZooms, type TypingRun } from "./typingZooms";
import type { Candidate } from "./verification";

type TimeRange = Pick<ZoomRegion, "startMs" | "endMs">;
export type GeneratedAutoZoom = Pick<
	ZoomRegion,
	"startMs" | "endMs" | "depth" | "focus" | "focusPath" | "mode"
> & {
	autoZoom: NonNullable<ZoomRegion["autoZoom"]>;
};

type Bounds = { left: number; top: number; right: number; bottom: number };
type Subject = TimeRange & { clipId: string; bounds: Bounds };
const subjectSizeLimit = 70;
const subjectGapMs = 900;

function overlaps(a: TimeRange, b: TimeRange) {
	return a.startMs < b.endMs && b.startMs < a.endMs;
}

function combineBounds(a: Bounds, b: Bounds): Bounds {
	return {
		left: Math.min(a.left, b.left),
		top: Math.min(a.top, b.top),
		right: Math.max(a.right, b.right),
		bottom: Math.max(a.bottom, b.bottom),
	};
}

function extent(box: Bounds) {
	return Math.max(box.right - box.left, box.bottom - box.top);
}

function subjectFor(highlight: Candidate): Subject {
	const { x, y } = highlight.position;
	const { width, height } = highlight.size;
	let bounds = { left: x, top: y, right: x + width, bottom: y + height };
	for (const point of highlight.highlightPath ?? []) {
		bounds = combineBounds(bounds, {
			left: point.x,
			top: point.y,
			right: point.x + point.width,
			bottom: point.y + point.height,
		});
	}
	return { clipId: highlight.clipId, startMs: highlight.startMs, endMs: highlight.endMs, bounds };
}

function planSubjectZooms(
	highlights: Candidate[],
	clipBounds: ReadonlyMap<string, TimeRange>,
	crop: CropRegion,
	blockers: TimeRange[],
): GeneratedAutoZoom[] {
	const subjects: Subject[] = [];
	for (const subject of highlights.map(subjectFor).sort((a, b) => a.startMs - b.startMs)) {
		if (
			extent(subject.bounds) > subjectSizeLimit ||
			blockers.some((range) => overlaps(range, subject))
		)
			continue;
		const previous = subjects[subjects.length - 1];
		if (
			previous?.clipId === subject.clipId &&
			subject.startMs <= previous.endMs + subjectGapMs
		) {
			const bounds = combineBounds(previous.bounds, subject.bounds);
			const span = {
				startMs: previous.startMs,
				endMs: Math.max(previous.endMs, subject.endMs),
			};
			if (
				extent(bounds) <= subjectSizeLimit &&
				!blockers.some((range) => overlaps(range, span))
			) {
				previous.endMs = span.endMs;
				previous.bounds = bounds;
				continue;
			}
		}
		subjects.push(subject);
	}

	const zooms: GeneratedAutoZoom[] = [];
	for (const subject of subjects) {
		const clip = clipBounds.get(subject.clipId);
		if (!clip) continue;
		const previous = zooms[zooms.length - 1];
		if (previous && subject.startMs < previous.endMs + 350) continue;
		let startMs = Math.max(clip.startMs, subject.startMs - 270, previous?.endMs ?? 0);
		let endMs = Math.min(clip.endMs, subject.endMs + 360);
		for (const blocker of blockers) {
			if (blocker.endMs <= subject.startMs) startMs = Math.max(startMs, blocker.endMs);
			if (blocker.startMs >= subject.endMs) endMs = Math.min(endMs, blocker.startMs);
		}
		if (endMs - startMs < 1050) continue;
		const { left, right, top, bottom } = subject.bounds;
		zooms.push({
			startMs: Math.round(startMs),
			endMs: Math.round(endMs),
			depth: extent(subject.bounds) <= 55 ? 2 : 1,
			focus: {
				cx: crop.x + (crop.width * (left + right)) / 200,
				cy: crop.y + (crop.height * (top + bottom)) / 200,
			},
			mode: "manual",
			autoZoom: "subject",
		});
	}
	return zooms;
}

export function planAutoZooms({
	typing,
	cursor,
	highlights,
	clips,
	clipBounds,
	sourceDurationMs,
	crop,
	masks,
	existingZooms,
}: {
	typing: TypingRun[];
	cursor: CursorTelemetryPoint[];
	highlights: Candidate[];
	clips: ClipRegion[];
	clipBounds: ReadonlyMap<string, TimeRange>;
	sourceDurationMs: number;
	crop: CropRegion;
	masks: TimeRange[];
	existingZooms: ZoomRegion[];
}): GeneratedAutoZoom[] {
	const reserved = existingZooms.filter((zoom) => !zoom.autoZoom);
	const typingZooms: GeneratedAutoZoom[] = joinNearbyTypingZooms(
		typing.filter((run) => !reserved.some((zoom) => overlaps(zoom, run))),
		crop,
		[...reserved, ...masks],
	).map((zoom) => ({ ...zoom, depth: 2, mode: "manual", autoZoom: "typing" }));

	const blockers = [...reserved, ...masks, ...typingZooms];
	const clickZooms: GeneratedAutoZoom[] = buildInteractionZoomSuggestions({
		cursorTelemetry: cursor.filter(
			({ cx, cy }) =>
				cx >= crop.x &&
				cx <= crop.x + crop.width &&
				cy >= crop.y &&
				cy <= crop.y + crop.height,
		),
		clipRegions: clips,
		totalMs: clips.length ? Math.max(...clips.map(({ endMs }) => endMs)) : sourceDurationMs,
		defaultDurationMs: DEFAULT_ZOOM_BLOCK_DURATION_MS,
		reservedSpans: blockers.map(({ startMs, endMs }) => ({ start: startMs, end: endMs })),
	}).suggestions.map(({ start, end, focus }) => ({
		startMs: Math.round(start),
		endMs: Math.round(end),
		depth: DEFAULT_AUTO_ZOOM_DEPTH,
		focus,
		mode: "auto",
		autoZoom: "click",
	}));
	return [
		...typingZooms,
		...clickZooms,
		...planSubjectZooms(highlights, clipBounds, crop, [...blockers, ...clickZooms]),
	].sort((a, b) => a.startMs - b.startMs);
}
