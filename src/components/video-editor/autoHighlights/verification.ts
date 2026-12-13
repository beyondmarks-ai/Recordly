import type {
	AutoHighlightKind,
	AutoHighlightSuggestion,
	HighlightBox,
	HighlightKeyframe,
} from "@/shared/autoHighlights";
import type { AnnotationRegion, CaptionCue } from "../types";
import type { HighlightFrames, Sample } from "./frames";
import { limitHighlightToNarration } from "./narration";
import { findHighlightLabels, findTextHighlightBoxes } from "./ocr";
import {
	alignSpotlightBox,
	createFrameFingerprinter,
	frameChange,
	getHighlightPalette,
	makeTextTracker,
	trackSpotlight,
} from "./vision";

export type GeneratedHighlight = Pick<
	AnnotationRegion,
	"startMs" | "endMs" | "position" | "size" | "highlightPalette" | "highlightPath" | "content"
> & { type: AutoHighlightKind };

export type Candidate = GeneratedHighlight & { clipId: string };

type HighlightSuggestion = Extract<AutoHighlightSuggestion, { kind: AutoHighlightKind }>;
type TrackedBox = { box: HighlightBox; path: HighlightKeyframe[] };
type Track = { startMs: number; endMs: number; frames: number; boxes: TrackedBox[] };
type Recognize = typeof import("./ocr").recognizeHighlightText;

const trackingResolution = 960;

function overlaps(a: HighlightBox, b: HighlightBox) {
	return (
		a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y
	);
}

function contains(box: HighlightBox, point: { x: number; y: number }, slop = 0) {
	return (
		point.x >= box.x - slop &&
		point.x <= box.x + box.width + slop &&
		point.y >= box.y - slop &&
		point.y <= box.y + box.height + slop
	);
}

export async function verifyHighlight({
	suggestion,
	samples,
	frames,
	clip,
	spoken,
	masks,
	recognize,
	requireIntent,
}: {
	suggestion: HighlightSuggestion;
	samples: Sample[];
	frames: HighlightFrames;
	clip: { startMs: number; endMs: number };
	spoken?: CaptionCue;
	masks: AnnotationRegion[];
	recognize: (index: number, canvas: HTMLCanvasElement) => ReturnType<Recognize>;
	requireIntent: boolean;
}): Promise<Candidate[]> {
	const anchor = samples[suggestion.anchorFrame];
	const rangeSamples = samples
		.slice(suggestion.startFrame, suggestion.endFrame + 1)
		.filter((sample) => sample.clipId === anchor.clipId);
	const mark =
		samples[suggestion.markedFrame ?? -1]?.mark ??
		anchor.mark ??
		rangeSamples.find((sample) => sample.mark && contains(suggestion.box, sample.mark, 2))
			?.mark;
	if (!spoken && !mark && requireIntent) return [];
	const span =
		spoken && !mark
			? limitHighlightToNarration({ ...anchor, ...clip }, spoken, suggestion.spokenPhrase)
			: mark
				? {
						startMs: Math.max(clip.startMs, mark.timeMs - 450),
						endMs: Math.min(clip.endMs, mark.timeMs + 1050),
					}
				: {
						startMs: rangeSamples[0].startMs,
						endMs: rangeSamples[rangeSamples.length - 1].endMs,
					};
	if (!span || span.endMs <= span.startMs) return [];
	const native = await frames.capture(anchor, Infinity);
	const items =
		suggestion.kind === "text-highlight" || suggestion.owner
			? await recognize(suggestion.anchorFrame, native)
			: [];
	const labels = suggestion.owner ? findHighlightLabels(items, suggestion.owner, native) : [];
	if (
		suggestion.kind === "spotlight" &&
		labels.length &&
		!labels.some((label) =>
			contains(
				suggestion.box,
				{ x: label.x + label.width / 2, y: label.y + label.height / 2 },
				2,
			),
		)
	)
		return [];
	const boxes =
		suggestion.kind === "spotlight"
			? [alignSpotlightBox(native, suggestion.box)]
			: findTextHighlightBoxes(
					items,
					suggestion.target,
					suggestion.box,
					native,
					suggestion.owner,
				);
	if (!boxes.length || (mark && !boxes.some((box) => contains(box, mark, 4)))) return [];

	const template = document.createElement("canvas");
	const scale = Math.min(1, trackingResolution / Math.max(native.width, native.height));
	template.width = Math.max(1, Math.round(native.width * scale));
	template.height = Math.max(1, Math.round(native.height * scale));
	template
		.getContext("2d", { willReadFrequently: true })
		?.drawImage(native, 0, 0, template.width, template.height);
	const fingerprintFrame = createFrameFingerprinter();
	const reference = fingerprintFrame(template);
	const computeTextBoxes =
		suggestion.kind === "text-highlight"
			? boxes.map((box) => makeTextTracker(template, box))
			: [];
	const tracks: Track[] = [];
	let active: Track | undefined;
	let previous: Uint8ClampedArray | undefined;
	await frames.scan(
		{
			clipId: anchor.clipId,
			startMs: Math.max(clip.startMs, span.startMs - 150),
			endMs: Math.min(clip.endMs, span.endMs + 150),
		},
		trackingResolution,
		({ canvas, startMs, endMs }) => {
			const fingerprint = fingerprintFrame(canvas);
			if (previous && frameChange(previous, fingerprint) > 0.48) active = undefined;
			previous = fingerprint;
			if (endMs <= span.startMs || startMs >= span.endMs) return;
			const matched = boxes.map((box, index) => {
				const position = active?.boxes[index].box ?? box;
				return suggestion.kind === "spotlight"
					? trackSpotlight(reference, fingerprint, box, position)
					: computeTextBoxes[index](canvas, position);
			});
			if (
				!matched.every((box) => box !== null) ||
				masks.some(
					(mask) =>
						mask.startMs < endMs &&
						mask.endMs > startMs &&
						matched.some((box) => overlaps(box, { ...mask.position, ...mask.size })),
				)
			) {
				active = undefined;
				return;
			}
			if (!active) {
				active = {
					startMs,
					endMs,
					frames: 0,
					boxes: matched.map((box) => ({ box, path: [] })),
				};
				tracks.push(active);
			}
			active.frames++;
			active.endMs = endMs;
			for (const [index, box] of matched.entries()) {
				const tracked = active.boxes[index];
				if (!tracked.path.length || tracked.box.x !== box.x || tracked.box.y !== box.y)
					tracked.path.push({ ...box, offsetMs: startMs - active.startMs });
				tracked.box = box;
			}
		},
	);
	const focus = mark?.timeMs ?? anchor.timeMs;
	const distance = (run: Track) => Math.max(run.startMs - focus, focus - run.endMs, 0);
	const best = tracks
		.filter((run) => run.frames >= 2 || run.endMs - run.startMs >= 150)
		.sort(
			(a, b) => distance(a) - distance(b) || b.endMs - b.startMs - (a.endMs - a.startMs),
		)[0];
	if (!best || (mark && distance(best) > 125)) return [];
	return best.boxes.map(({ path }, index) => {
		const { x, y, width, height } = path[0];
		return {
			clipId: anchor.clipId,
			startMs: best.startMs,
			endMs: best.endMs,
			type: suggestion.kind,
			content: suggestion.target,
			position: { x, y },
			size: { width, height },
			...(path.length > 1 ? { highlightPath: path } : {}),
			...(suggestion.kind === "text-highlight"
				? { highlightPalette: getHighlightPalette(native, boxes[index]) }
				: {}),
		};
	});
}
