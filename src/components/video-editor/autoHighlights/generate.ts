import type { AutoHighlightSuggestion } from "@/shared/autoHighlights";
import type { RecordingZoomMarker } from "@/shared/recordingZoom";
import type {
	AnnotationRegion,
	CaptionCue,
	ClipRegion,
	CropRegion,
	CursorTelemetryPoint,
	ZoomRegion,
} from "../types";
import { getSafeClipSpeed } from "../types";
import { getAnnotationGeometry } from "../videoPlayback/annotationGeometry";
import { discoverHighlightSamples } from "./discovery";
import {
	frameJpeg,
	type HighlightFrames,
	planHighlightSamples,
	type Sample,
	withHighlightFrames,
} from "./frames";
import { narrationForSample } from "./narration";
import { recognizeHighlightText } from "./ocr";
import { getRecordedTypingRuns, resolveTypingZooms, typingCue } from "./typingZooms";
import { type Candidate, verifyHighlight } from "./verification";
import { planAutoZooms } from "./zoomPlanning";
export type { GeneratedHighlight } from "./verification";

export type AutoHighlightProgress = {
	phase: "scan" | "capture" | "analyze" | "verify";
	batch: number;
	batches: number;
	completed: number;
	total: number;
};

function cursorCue(sample: Sample, cursor: CursorTelemetryPoint[], crop: CropRegion) {
	if (sample.mark)
		return `Mark Highlight at x=${Math.round(sample.mark.x * 10)}, y=${Math.round(sample.mark.y * 10)}`;
	const click = cursor.find(
		(point) =>
			(point.interactionType === "click" || point.interactionType === "double-click") &&
			Math.abs(point.timeMs - sample.sourceMs) <= 500,
	);
	let position = "";
	if (click) {
		const x = Math.round(((click.cx - crop.x) / crop.width) * 1000);
		const y = Math.round(((click.cy - crop.y) / crop.height) * 1000);
		if (x >= 0 && x <= 1000 && y >= 0 && y <= 1000) position = `Click at x=${x}, y=${y}`;
	}
	return position;
}

function mergeMatches(candidates: Candidate[]) {
	const merged: Candidate[] = [];
	for (const item of candidates.sort((a, b) => a.startMs - b.startMs)) {
		const overlap = merged.find((previous) => {
			if (
				previous.clipId !== item.clipId ||
				previous.type !== item.type ||
				previous.content.toLowerCase() !== item.content.toLowerCase() ||
				previous.endMs <= item.startMs ||
				previous.highlightPalette !== item.highlightPalette
			)
				return false;
			const prior = getAnnotationGeometry(previous, item.startMs);
			return (
				Math.abs(prior.position.x - item.position.x) <= 1.5 &&
				Math.abs(prior.position.y - item.position.y) <= 1.5 &&
				Math.abs(prior.size.width - item.size.width) <= 2 &&
				Math.abs(prior.size.height - item.size.height) <= 1.5
			);
		});
		if (!overlap) {
			merged.push(item);
		} else if (item.endMs > overlap.endMs) {
			const offset = item.startMs - overlap.startMs;
			if (item.highlightPath || overlap.highlightPath) {
				const box = getAnnotationGeometry(item, overlap.endMs);
				const cutoff = overlap.endMs - overlap.startMs;
				overlap.highlightPath = [
					...(overlap.highlightPath ?? [
						{ ...overlap.position, ...overlap.size, offsetMs: 0 },
					]),
					{ ...box.position, ...box.size, offsetMs: cutoff },
					...(item.highlightPath ?? []).flatMap((point) =>
						point.offsetMs + offset > cutoff
							? [{ ...point, offsetMs: point.offsetMs + offset }]
							: [],
					),
				];
			}
			overlap.endMs = item.endMs;
		}
	}
	return merged;
}

async function verifySuggestions(
	samples: Sample[],
	frames: HighlightFrames,
	clips: Map<string, { startMs: number; endMs: number }>,
	masks: AnnotationRegion[],
	suggestions: AutoHighlightSuggestion[],
	signal: AbortSignal,
	reportOcrError: () => void,
	reportProgress: (completed: number, total: number) => void,
	resolveTyping: (suggestion: Extract<AutoHighlightSuggestion, { kind: "typing-zoom" }>) => void,
	narration: Map<number, CaptionCue> | null,
) {
	const result: Candidate[] = [];
	const ocr = new Map<number, ReturnType<typeof recognizeHighlightText>>();
	const recognize = (index: number, canvas: HTMLCanvasElement) => {
		if (!ocr.has(index))
			ocr.set(
				index,
				recognizeHighlightText(canvas).catch(() => {
					signal.throwIfAborted();
					reportOcrError();
					return [];
				}),
			);
		return ocr.get(index)!;
	};
	for (const [index, suggestion] of suggestions.entries()) {
		signal.throwIfAborted();
		reportProgress(index, suggestions.length);
		if (suggestion.kind === "typing-zoom") {
			resolveTyping(suggestion);
			continue;
		}
		const clip = clips.get(samples[suggestion.anchorFrame]?.clipId);
		if (!clip) continue;
		result.push(
			...(await verifyHighlight({
				suggestion,
				samples,
				frames,
				clip,
				masks,
				recognize,
				spoken: narration?.get(suggestion.narrationCue ?? 0),
				requireIntent: narration !== null,
			})),
		);
	}
	reportProgress(suggestions.length, suggestions.length);
	return result;
}

export async function generateAutoHighlights({
	path,
	crop,
	clips,
	sourceDurationMs,
	captions,
	cursor,
	annotations,
	recordingZoomMarkers,
	existingZooms,
	signal,
	onProgress,
}: {
	path: string;
	crop: CropRegion;
	clips: ClipRegion[];
	sourceDurationMs: number;
	captions: CaptionCue[];
	cursor: CursorTelemetryPoint[];
	annotations: AnnotationRegion[];
	recordingZoomMarkers: RecordingZoomMarker[];
	existingZooms: ZoomRegion[];
	signal: AbortSignal;
	onProgress: (progress: AutoHighlightProgress) => void;
}) {
	const coarse = planHighlightSamples(clips, sourceDurationMs);
	if (!coarse.length) throw new Error("There are no recording frames to analyze.");
	const masks = annotations.filter((item) => item.type === "blur");
	const typingRuns = getRecordedTypingRuns(
		recordingZoomMarkers,
		clips,
		sourceDurationMs,
		crop,
		masks,
	);
	const clipBounds = new Map(
		clips.length
			? clips.map((clip) => [clip.id, clip])
			: [["source", { id: "source", startMs: 0, endMs: sourceDurationMs, speed: 1 }]],
	);
	return withHighlightFrames(
		path,
		crop,
		clips,
		sourceDurationMs,
		masks,
		signal,
		async (frames) => {
			const batches = await discoverHighlightSamples(
				coarse,
				frames,
				captions,
				cursor,
				recordingZoomMarkers,
				crop,
				(id) => {
					const clip = clipBounds.get(id);
					return clip ? getSafeClipSpeed(clip) : 1;
				},
				(completed, total) =>
					onProgress({ phase: "scan", batch: 0, batches: 1, completed, total }),
			);
			const candidates: Candidate[] = [];
			const typingRunsSelected = [...typingRuns];
			let ocrUnavailable = false;
			let skipped = false;
			for (const [batch, samples] of batches.entries()) {
				signal.throwIfAborted();
				const report = (
					phase: AutoHighlightProgress["phase"],
					completed: number,
					total: number,
				) => onProgress({ phase, batch, batches: batches.length, completed, total });
				report("capture", 0, samples.length);
				const captured = [];
				for (const sample of samples) {
					captured.push({ jpeg: frameJpeg(await frames.capture(sample)), sample });
					report("capture", captured.length, samples.length);
				}
				report("analyze", 0, 1);
				const exposedCues = new Map<number, CaptionCue>();
				const result = await window.electronAPI.analyzeAutoHighlights(
					captured.map(({ sample, jpeg }) => ({
						timeMs: sample.timeMs,
						jpeg,
						cue: [
							narrationForSample(sample, captions, masks, exposedCues),
							cursorCue(sample, cursor, crop),
							typingCue(sample, typingRuns, crop),
						]
							.filter(Boolean)
							.join(" | "),
					})),
				);
				signal.throwIfAborted();
				if (!result.success) throw new Error(result.error);
				skipped ||= result.skipped === true;
				candidates.push(
					...(await verifySuggestions(
						samples,
						frames,
						clipBounds,
						masks,
						result.suggestions,
						signal,
						() => {
							ocrUnavailable = true;
						},
						(completed, total) => report("verify", completed, total),
						(suggestion) => {
							typingRunsSelected.push(
								...resolveTypingZooms(suggestion, samples, typingRuns, crop, masks),
							);
						},
						captions.length ? exposedCues : null,
					)),
				);
			}
			const highlights = mergeMatches(candidates);
			return {
				highlights: highlights.map(({ clipId: _clipId, ...item }) => item),
				zooms: planAutoZooms({
					typing: typingRunsSelected,
					cursor,
					highlights,
					clips,
					clipBounds,
					sourceDurationMs,
					crop,
					masks,
					existingZooms,
				}),
				ocrUnavailable,
				skipped,
			};
		},
	);
}
