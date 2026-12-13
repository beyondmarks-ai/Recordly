import { ALL_FORMATS, Input, UrlSource, type VideoSample, VideoSampleSink } from "mediabunny";
import { getRenderableVideoUrl } from "@/lib/assetPath";
import { AUTO_HIGHLIGHT_BATCH_SIZE, AUTO_HIGHLIGHT_MAX_FRAME_BYTES } from "@/shared/autoHighlights";
import type { AnnotationRegion, ClipRegion, CropRegion } from "../types";
import { getClipSourceStartMs, getSafeClipSpeed, sortClipRegions } from "../types";

export type Sample = {
	timeMs: number;
	startMs: number;
	endMs: number;
	sourceMs: number;
	clipId: string;
	mark?: { timeMs: number; x: number; y: number };
};

function highlightSequence(clips: ClipRegion[], durationMs: number) {
	return clips.length
		? sortClipRegions(clips)
		: [{ id: "source", startMs: 0, endMs: durationMs, speed: 1 }];
}

export function planHighlightSamples(clips: ClipRegion[], sourceDurationMs: number): Sample[][] {
	const sequence = highlightSequence(clips, sourceDurationMs);
	const duration = sequence.reduce(
		(total, clip) => total + Math.max(0, clip.endMs - clip.startMs),
		0,
	);
	const interval = Math.max(1000, Math.ceil(duration / 160));
	const samples = sequence.flatMap((clip) => {
		const duration = clip.endMs - clip.startMs;
		const count = Math.ceil(duration / interval);
		return Array.from({ length: Math.max(0, count) }, (_, index) => {
			const startMs = Math.round(clip.startMs + index * interval);
			const endMs = Math.round(Math.min(clip.endMs, startMs + interval));
			const timeMs = Math.floor((startMs + endMs) / 2);
			return {
				startMs,
				endMs,
				timeMs,
				clipId: clip.id,
				sourceMs:
					getClipSourceStartMs(clip) + (timeMs - clip.startMs) * getSafeClipSpeed(clip),
			};
		});
	});
	const batches: Sample[][] = [];
	for (let index = 0; index < samples.length; index += AUTO_HIGHLIGHT_BATCH_SIZE)
		batches.push(samples.slice(index, index + AUTO_HIGHLIGHT_BATCH_SIZE));
	return batches;
}

export function frameJpeg(canvas: HTMLCanvasElement) {
	const scale = Math.min(1, 960 / Math.max(canvas.width, canvas.height));
	const sample = document.createElement("canvas");
	sample.width = Math.max(1, Math.round(canvas.width * scale));
	sample.height = Math.max(1, Math.round(canvas.height * scale));
	sample.getContext("2d")!.drawImage(canvas, 0, 0, sample.width, sample.height);
	const limit = Math.ceil(AUTO_HIGHLIGHT_MAX_FRAME_BYTES / 3) * 4;
	for (const quality of [0.82, 0.66, 0.45, 0.25]) {
		const jpeg = sample.toDataURL("image/jpeg", quality).split(",")[1];
		if (jpeg && jpeg.length <= limit) return jpeg;
	}
	throw new Error("A recording frame exceeded the Auto Highlight request size.");
}

export type FrameRange = Pick<Sample, "clipId" | "startMs" | "endMs">;
export type PresentedFrame = {
	startMs: number;
	endMs: number;
	canvas: HTMLCanvasElement;
};

export interface HighlightFrames {
	capture: (sample: Sample, maxSide?: number) => Promise<HTMLCanvasElement>;
	// The scan reuses its canvas. A visitor can read it until its next invocation.
	scan: (
		range: FrameRange,
		maxSide: number,
		visit: (frame: PresentedFrame) => void,
	) => Promise<void>;
}

export async function withHighlightFrames<T>(
	path: string,
	crop: CropRegion,
	clips: ClipRegion[],
	sourceDurationMs: number,
	annotations: readonly AnnotationRegion[],
	signal: AbortSignal,
	run: (frames: HighlightFrames) => Promise<T>,
) {
	const url = await getRenderableVideoUrl(path);
	const input = new Input({ formats: ALL_FORMATS, source: new UrlSource(url) });
	const cancel = () => input.dispose();
	signal.addEventListener("abort", cancel, { once: true });
	const masks = annotations.filter((annotation) => annotation.type === "blur");
	const sequence = new Map(
		highlightSequence(clips, sourceDurationMs).map((clip) => [clip.id, clip]),
	);
	try {
		signal.throwIfAborted();
		const video = await input.getPrimaryVideoTrack();
		if (!video || !(await video.canDecode()))
			throw new Error("This recording’s video format cannot be analyzed frame by frame.");
		const first = await video.getFirstTimestamp();
		const origin = Math.max(0, await input.getFirstTimestamp());
		const sink = new VideoSampleSink(video);
		const toTimestamp = (sourceMs: number) => origin + sourceMs / 1000;
		const draw = (
			layer: VideoSample,
			canvas: HTMLCanvasElement,
			maxSide: number,
			startMs: number,
			endMs: number,
		) => {
			const width = layer.displayWidth * crop.width;
			const height = layer.displayHeight * crop.height;
			if (!(width > 0 && height > 0))
				throw new Error("The recording has no readable picture.");
			const scale = Math.min(1, maxSide / Math.max(width, height));
			const w = Math.max(1, Math.round(width * scale));
			const h = Math.max(1, Math.round(height * scale));
			if (canvas.width !== w) canvas.width = w;
			if (canvas.height !== h) canvas.height = h;
			const ctx = canvas.getContext("2d", { willReadFrequently: true });
			if (!ctx) throw new Error("The Auto Highlight canvas is unavailable.");
			layer.draw(
				ctx,
				crop.x * layer.displayWidth,
				crop.y * layer.displayHeight,
				width,
				height,
				0,
				0,
				canvas.width,
				canvas.height,
			);
			// Cloud analysis gets opaque masks, including subpixel boundary coverage.
			ctx.fillStyle = "#000";
			for (const mask of masks) {
				if (mask.endMs < startMs || mask.startMs > endMs) continue;
				const left = Math.floor((mask.position.x * canvas.width) / 100);
				const top = Math.floor((mask.position.y * canvas.height) / 100);
				const right = Math.ceil(((mask.position.x + mask.size.width) * canvas.width) / 100);
				const bottom = Math.ceil(
					((mask.position.y + mask.size.height) * canvas.height) / 100,
				);
				ctx.fillRect(left, top, right - left, bottom - top);
			}
			return canvas;
		};
		return await run({
			async capture(sample, maxSide = 960) {
				signal.throwIfAborted();
				const frame = await sink.getSample(Math.max(first, toTimestamp(sample.sourceMs)));
				if (!frame) throw new Error("The recording frame is unavailable.");
				try {
					return draw(
						frame,
						document.createElement("canvas"),
						maxSide,
						sample.startMs,
						sample.endMs,
					);
				} finally {
					frame.close();
				}
			},
			async scan(range, maxSide, visit) {
				const clip = sequence.get(range.clipId);
				if (!clip) return;
				const start = Math.max(range.startMs, clip.startMs);
				const end = Math.min(range.endMs, clip.endMs);
				if (end <= start) return;
				const speed = getSafeClipSpeed(clip);
				const sourceStart = getClipSourceStartMs(clip);
				const from = toTimestamp(sourceStart + (start - clip.startMs) * speed);
				const to = toTimestamp(sourceStart + (end - clip.startMs) * speed);
				const projectTime = (time: number) =>
					clip.startMs + ((time - origin) * 1000 - sourceStart) / speed;
				const canvas = document.createElement("canvas");
				const present = (frame: VideoSample, next: number) => {
					signal.throwIfAborted();
					const startMs = Math.max(start, projectTime(frame.timestamp));
					const endMs = Math.min(end, projectTime(next));
					if (endMs - startMs < 0.001) return;
					draw(frame, canvas, maxSide, startMs, endMs);
					visit({ startMs, endMs, canvas });
				};
				let previous = from >= first ? await sink.getSample(from) : null;
				try {
					for await (const frame of sink.samples(Math.max(first, from), to)) {
						if (previous && frame.timestamp <= previous.timestamp) {
							frame.close();
							continue;
						}
						try {
							if (previous) present(previous, frame.timestamp);
						} catch (error) {
							frame.close();
							throw error;
						} finally {
							previous?.close();
							previous = null;
						}
						previous = frame;
					}
					if (previous) present(previous, to);
				} finally {
					previous?.close();
				}
			},
		});
	} finally {
		signal.removeEventListener("abort", cancel);
		if (!input.disposed) input.dispose();
	}
}
