import { AUTO_HIGHLIGHT_BATCH_SIZE } from "@/shared/autoHighlights";
import type { RecordingZoomMarker } from "@/shared/recordingZoom";
import type { CaptionCue, CropRegion, CursorTelemetryPoint } from "../types";
import type { HighlightFrames, Sample } from "./frames";
import { createFrameFingerprinter, frameChange } from "./vision";

export async function discoverHighlightSamples(
	coarse: Sample[][],
	frames: HighlightFrames,
	captions: CaptionCue[],
	cursor: CursorTelemetryPoint[],
	markers: RecordingZoomMarker[],
	crop: CropRegion,
	speedForClip: (id: string) => number,
	report: (completed: number, total: number) => void,
) {
	const samples = coarse.flat();
	const scenes = new Map<Sample, { timeMs: number; strength: number }>();
	const groups = new Map<string, Sample[]>();
	for (const sample of samples) {
		const group = groups.get(sample.clipId);
		if (group) group.push(sample);
		else groups.set(sample.clipId, [sample]);
	}
	let completed = 0;
	const fingerprintFrame = createFrameFingerprinter();
	report(completed, samples.length);
	for (const [clipId, group] of groups) {
		let index = 0;
		let previous: Uint8ClampedArray | undefined;
		await frames.scan(
			{ clipId, startMs: group[0].startMs, endMs: group[group.length - 1].endMs },
			320,
			(frame) => {
				const fingerprint = fingerprintFrame(frame.canvas);
				while (group[index + 1] && frame.startMs >= group[index].endMs) {
					index++;
					report(++completed, samples.length);
				}
				const sample = group[index];
				if (previous) {
					const strength = frameChange(previous, fingerprint);
					if (strength > (scenes.get(sample)?.strength ?? 0.025)) {
						scenes.set(sample, {
							timeMs: Math.min(sample.endMs - 1, frame.startMs + 70),
							strength,
						});
					}
				}
				previous = fingerprint;
			},
		);
		completed += group.length - index;
		report(completed, samples.length);
	}
	const marks = markers.filter((marker) => marker.highlightMark);
	const clicks = cursor.filter(
		(point) => point.interactionType === "click" || point.interactionType === "double-click",
	);
	const selected = samples.flatMap((sample) => {
		const speed = speedForClip(sample.clipId);
		const toEdited = (source: number) => sample.timeMs + (source - sample.sourceMs) / speed;
		const at = (timeMs: number, mark?: Sample["mark"]): Sample => {
			const time = Math.max(sample.startMs, Math.min(sample.endMs - 1, Math.round(timeMs)));
			return {
				...sample,
				timeMs: time,
				sourceMs: sample.sourceMs + (time - sample.timeMs) * speed,
				mark,
			};
		};
		const points = marks.flatMap((point) => {
			const timeMs = toEdited(point.timeMs);
			if (timeMs < sample.startMs || timeMs >= sample.endMs) return [];
			const x = ((point.cx - crop.x) / crop.width) * 100;
			const y = ((point.cy - crop.y) / crop.height) * 100;
			return x >= 0 && x <= 100 && y >= 0 && y <= 100 ? [at(timeMs, { timeMs, x, y })] : [];
		});
		const cue = captions.find(
			(cue) => cue.startMs < sample.endMs && cue.endMs > sample.startMs,
		);
		const click = clicks.find((point) => {
			const time = toEdited(point.timeMs);
			return time >= sample.startMs && time < sample.endMs;
		});
		const scene = scenes.get(sample);
		const anchor = click
			? at(toEdited(click.timeMs) + 120)
			: cue
				? at(
						(Math.max(sample.startMs, cue.startMs) +
							Math.min(sample.endMs, cue.endMs)) /
							2,
					)
				: sample;
		const primary = points.length ? points : [anchor];
		if (scene && primary.every(({ timeMs }) => Math.abs(timeMs - scene.timeMs) > 125))
			primary.push(at(scene.timeMs));
		return primary.sort((a, b) => a.timeMs - b.timeMs);
	});
	const batches: Sample[][] = [];
	for (let index = 0; index < selected.length; index += AUTO_HIGHLIGHT_BATCH_SIZE)
		batches.push(selected.slice(index, index + AUTO_HIGHLIGHT_BATCH_SIZE));
	return batches;
}
