import { isCinematicZoomMotion } from "../cursorMotionPresets";
import type { CropRegion, ZoomFocus, ZoomRegion } from "../types";
import {
	DEFAULT_CONNECTED_ZOOM_DURATION_MS,
	DEFAULT_CONNECTED_ZOOM_GAP_MS,
	DEFAULT_ZOOM_IN_DURATION_MS,
	DEFAULT_ZOOM_OUT_DURATION_MS,
	ZOOM_DEPTH_SCALES,
} from "../types";
import { clampFocusToScale, projectZoomFocusToViewport } from "./focusUtils";
import { easeOutZoom, smoothStep } from "./mathUtils";
import { getZoomTransitionDurationMs, sampleZoomTransition } from "./zoomTransition";

const RECORDED_ZOOM_RELEASE_MS = 500;
const SUBJECT_ZOOM_RAMP_MS = 260;
type ZoomEnvelopeRegion = Pick<ZoomRegion, "startMs" | "endMs" | "focusPath" | "autoZoom">;

export type DominantRegionOptions = {
	sourceCrop?: CropRegion;
	connectZooms?: boolean;
	zoomInDurationMs?: number;
	zoomOutDurationMs?: number;
	connectedZoomGapMs?: number;
	connectedZoomDurationMs?: number;
};

type ConnectedRegionPair = {
	currentRegion: ZoomRegion;
	nextRegion: ZoomRegion;
	transitionStart: number;
	transitionEnd: number;
};

type ConnectedPanTransition = {
	key: string;
	progress: number;
	startFocus: ZoomFocus;
	endFocus: ZoomFocus;
	startScale: number;
	endScale: number;
};

function connectionKey(pair: ConnectedRegionPair) {
	return `${pair.currentRegion.id}:${pair.nextRegion.id}:${pair.transitionStart}`;
}

function positiveDuration(value: number | undefined, fallback: number) {
	return Number.isFinite(value) ? Math.max(1, value!) : fallback;
}

function entryDuration(region: ZoomEnvelopeRegion, requested?: number) {
	const duration = positiveDuration(requested, DEFAULT_ZOOM_IN_DURATION_MS);
	if (region.focusPath) return Math.min(180, duration);
	return region.autoZoom === "subject" ? Math.min(SUBJECT_ZOOM_RAMP_MS, duration) : duration;
}

function exitDuration(region: ZoomEnvelopeRegion, requested?: number) {
	const duration = positiveDuration(requested, DEFAULT_ZOOM_OUT_DURATION_MS);
	return region.autoZoom === "subject" ? Math.min(SUBJECT_ZOOM_RAMP_MS, duration) : duration;
}

/** Transition clocks are independent; short blocks overlap their ramps. */
export function getZoomRegionTiming(
	region: ZoomEnvelopeRegion,
	options: Pick<DominantRegionOptions, "zoomInDurationMs" | "zoomOutDurationMs"> = {},
) {
	const cinematic = isCinematicZoomMotion(options);
	const zoomInDurationMs = getZoomTransitionDurationMs(
		entryDuration(region, options.zoomInDurationMs),
		cinematic,
	);
	return {
		zoomInEnd: region.startMs + zoomInDurationMs,
		zoomOutStart: region.focusPath
			? region.endMs
			: region.endMs -
				getZoomTransitionDurationMs(
					exitDuration(region, options.zoomOutDurationMs),
					cinematic,
				),
		zoomOutEnd: region.focusPath ? region.endMs + RECORDED_ZOOM_RELEASE_MS : region.endMs,
	};
}

export function computeRegionStrength(
	region: ZoomEnvelopeRegion,
	timeMs: number,
	options: Pick<DominantRegionOptions, "zoomInDurationMs" | "zoomOutDurationMs"> = {},
	nextZoomStartMs?: number,
) {
	if (timeMs <= region.startMs || region.endMs <= region.startMs) {
		return 0;
	}
	const { zoomInEnd, zoomOutStart, zoomOutEnd } = getZoomRegionTiming(region, options);
	const end = Math.min(zoomOutEnd, nextZoomStartMs ?? zoomOutEnd);
	if (timeMs >= end) return 0;
	const cinematic = isCinematicZoomMotion(options);

	const entry = sampleZoomTransition(
		(Math.min(timeMs, region.endMs) - region.startMs) / (zoomInEnd - region.startMs),
		entryDuration(region, options.zoomInDurationMs),
		cinematic,
	);
	if (region.focusPath) {
		return timeMs <= zoomOutStart
			? entry
			: entry * (1 - smoothStep((timeMs - zoomOutStart) / (end - zoomOutStart)));
	}
	const exit = sampleZoomTransition(
		(timeMs - zoomOutStart) / (region.endMs - zoomOutStart),
		exitDuration(region, options.zoomOutDurationMs),
		cinematic,
	);
	return entry * (1 - exit);
}

/** A connected destination must arrive before its final release can start. */
export function getConnectedZoomEndMs(
	region: Pick<ZoomRegion, "startMs" | "endMs">,
	options: Pick<DominantRegionOptions, "zoomInDurationMs" | "zoomOutDurationMs"> = {},
) {
	const exitDurationMs = getZoomTransitionDurationMs(
		positiveDuration(options.zoomOutDurationMs, DEFAULT_ZOOM_OUT_DURATION_MS),
		isCinematicZoomMotion(options),
	);
	return Math.max(region.endMs, region.startMs + exitDurationMs);
}

function getChainRegion(
	region: ZoomRegion,
	pairs: ConnectedRegionPair[],
	options: DominantRegionOptions,
): ZoomRegion {
	let first = region;
	let last = region;
	for (let i = 0; i < pairs.length; i += 1) {
		const incoming = pairs.find((pair) => pair.nextRegion.id === first.id);
		if (!incoming) break;
		first = incoming.currentRegion;
	}
	for (let i = 0; i < pairs.length; i += 1) {
		const outgoing = pairs.find((pair) => pair.currentRegion.id === last.id);
		if (!outgoing) break;
		last = outgoing.nextRegion;
	}
	return {
		...region,
		startMs: first.startMs,
		endMs: first.id === last.id ? last.endMs : getConnectedZoomEndMs(last, options),
	};
}

function sampleEnvelope(
	region: ZoomRegion,
	timeMs: number,
	pairs: ConnectedRegionPair[],
	options: DominantRegionOptions,
	nextZoomStartMs?: number,
) {
	const chain = getChainRegion(region, pairs, options);
	const strength = computeRegionStrength(chain, timeMs, options, nextZoomStartMs);
	return {
		strength,
		zoomingOut:
			strength > 0 &&
			computeRegionStrength(chain, timeMs + 0.5, options, nextZoomStartMs) <
				computeRegionStrength(chain, timeMs - 0.5, options, nextZoomStartMs),
	};
}

function getResolvedFocus(
	region: ZoomRegion,
	zoomScale: number,
	sourceCrop?: CropRegion,
	timeMs = region.startMs,
): ZoomFocus {
	// Project the original point before clamping, otherwise edge targets lose
	// their source location before they can be mapped into the crop.
	const focus = sampleRecordedFocus(region, timeMs);
	return clampFocusToScale(
		projectZoomFocusToViewport({ ...region, focus }, sourceCrop),
		zoomScale,
	);
}

function sampleRecordedFocus(region: ZoomRegion, timeMs: number): ZoomFocus {
	const samples = region.focusPath;
	if (!samples?.length) return region.focus;

	// Smooth the recorded moves and keep the same target throughout the release.
	const easingMs = 90;
	const offset = Math.max(0, Math.min(timeMs, region.endMs) - region.startMs - easingMs);
	let low = 0;
	let high = samples.length;
	while (low < high) {
		const middle = (low + high) >>> 1;
		if (samples[middle].offsetMs <= offset) low = middle + 1;
		else high = middle;
	}
	const previous = samples[low - 1];
	const from = previous ?? region.focus;
	const next = samples[low];
	if (!next) return from;
	const start = Math.max(previous?.offsetMs ?? 0, next.offsetMs - easingMs);
	if (offset <= start) return from;
	const blend = (offset - start) / (next.offsetMs - start);
	return { cx: from.cx + (next.cx - from.cx) * blend, cy: from.cy + (next.cy - from.cy) * blend };
}

function getConnectedRegionPairs(regions: ZoomRegion[], options: DominantRegionOptions) {
	const sortedRegions = [...regions].sort((a, b) => a.startMs - b.startMs);
	const pairs: ConnectedRegionPair[] = [];

	for (let index = sortedRegions.length - 2; index >= 0; index -= 1) {
		const currentRegion = sortedRegions[index];
		const nextRegion = sortedRegions[index + 1];
		const gapMs = nextRegion.startMs - currentRegion.endMs;
		const gapLimit = Number.isFinite(options.connectedZoomGapMs)
			? Math.max(0, Math.min(options.connectedZoomGapMs!, DEFAULT_CONNECTED_ZOOM_GAP_MS))
			: DEFAULT_CONNECTED_ZOOM_GAP_MS;

		if (
			currentRegion.focusPath ||
			nextRegion.focusPath ||
			currentRegion.autoZoom === "subject" ||
			nextRegion.autoZoom === "subject" ||
			gapMs < 0 ||
			gapMs > gapLimit ||
			currentRegion.endMs <= currentRegion.startMs ||
			nextRegion.endMs <= nextRegion.startMs
		) {
			continue;
		}
		const following = sortedRegions[index + 2];
		const destinationEnd = getConnectedZoomEndMs(nextRegion, options);
		if (
			destinationEnd > nextRegion.endMs &&
			following &&
			following.endMs > following.startMs &&
			following.startMs < destinationEnd &&
			!pairs.some((pair) => pair.currentRegion.id === nextRegion.id)
		) {
			// Keep this zoom independent if a later block leaves no room for its
			// connected exit. Rendering and the timeline must agree on its bounds.
			continue;
		}
		const targetDurationMs = positiveDuration(
			options.connectedZoomDurationMs,
			DEFAULT_CONNECTED_ZOOM_DURATION_MS,
		);
		// At a shared edge, use the tail of the outgoing block to reach the next framing.
		const transitionEnd = Math.min(nextRegion.startMs, currentRegion.endMs + targetDurationMs);
		const transitionStart =
			gapMs === 0
				? Math.max(currentRegion.startMs, transitionEnd - targetDurationMs)
				: currentRegion.endMs;
		if (transitionEnd <= transitionStart) continue;

		pairs.push({
			currentRegion,
			nextRegion,
			transitionStart,
			transitionEnd,
		});
	}

	return pairs;
}

function getActiveRegion(
	regions: ZoomRegion[],
	timeMs: number,
	connectedPairs: ConnectedRegionPair[],
	options: DominantRegionOptions,
) {
	const activeRegions = regions
		.map((region) => {
			const incomingPair = connectedPairs.find((pair) => pair.nextRegion.id === region.id);
			const activeStart = incomingPair?.transitionEnd ?? region.startMs;
			const activeEnd =
				incomingPair && !connectedPairs.some((pair) => pair.currentRegion.id === region.id)
					? getConnectedZoomEndMs(region, options)
					: region.endMs + (region.focusPath ? RECORDED_ZOOM_RELEASE_MS : 0);
			const nextZoomStart =
				region.focusPath && timeMs >= region.endMs && timeMs < activeEnd
					? regions.reduce((end, next) => {
							// Finish releasing before the next zoom starts, even after a quick re-press.
							return next.startMs >= region.endMs && next.endMs > next.startMs
								? Math.min(end, next.startMs)
								: end;
						}, activeEnd)
					: undefined;
			return {
				region,
				...(timeMs >= activeStart && timeMs < (nextZoomStart ?? activeEnd)
					? sampleEnvelope(region, timeMs, connectedPairs, options, nextZoomStart)
					: { strength: 0, zoomingOut: false }),
			};
		})
		.filter((entry) => entry.strength > 0)
		.sort((left, right) => {
			if (right.strength !== left.strength) {
				return right.strength - left.strength;
			}

			return right.region.startMs - left.region.startMs;
		});

	if (activeRegions.length === 0) {
		return null;
	}

	const activeRegion = activeRegions[0].region;
	const activeScale = ZOOM_DEPTH_SCALES[activeRegion.depth];
	const incomingPair = connectedPairs.find((pair) => pair.nextRegion.id === activeRegion.id);

	return {
		region: {
			...activeRegion,
			focus: getResolvedFocus(activeRegion, activeScale, options.sourceCrop, timeMs),
			focusSpace: "viewport" as const,
		},
		strength: activeRegions[0].strength,
		zoomingOut: activeRegions[0].zoomingOut,
		blendedScale: null,
		completedTransition:
			incomingPair && timeMs >= incomingPair.transitionEnd
				? {
						key: connectionKey(incomingPair),
						progress: 1,
						startFocus: getResolvedFocus(
							incomingPair.currentRegion,
							ZOOM_DEPTH_SCALES[incomingPair.currentRegion.depth],
							options.sourceCrop,
						),
						endFocus: getResolvedFocus(activeRegion, activeScale, options.sourceCrop),
						startScale: ZOOM_DEPTH_SCALES[incomingPair.currentRegion.depth],
						endScale: activeScale,
					}
				: undefined,
	};
}

function getConnectedRegionTransition(
	timeMs: number,
	connectedPairs: ConnectedRegionPair[],
	options: DominantRegionOptions,
) {
	for (const pair of connectedPairs) {
		if (timeMs >= pair.transitionStart && timeMs < pair.transitionEnd) {
			const startScale = ZOOM_DEPTH_SCALES[pair.currentRegion.depth];
			const endScale = ZOOM_DEPTH_SCALES[pair.nextRegion.depth];
			// This is a moving goal, not a simulated camera. The renderer's one
			// live spring supplies acceleration and settling for the connected move.
			const progress = easeOutZoom(
				(timeMs - pair.transitionStart) / (pair.transitionEnd - pair.transitionStart),
			);
			const startFocus = getResolvedFocus(pair.currentRegion, startScale, options.sourceCrop);
			const endFocus = getResolvedFocus(pair.nextRegion, endScale, options.sourceCrop);
			const scale = startScale + (endScale - startScale) * progress;
			return {
				region: {
					...pair.nextRegion,
					focus: clampFocusToScale(
						{
							cx: startFocus.cx + (endFocus.cx - startFocus.cx) * progress,
							cy: startFocus.cy + (endFocus.cy - startFocus.cy) * progress,
						},
						scale,
					),
					focusSpace: "viewport" as const,
				},
				...sampleEnvelope(pair.currentRegion, timeMs, connectedPairs, options),
				blendedScale: scale,
				transition: {
					key: connectionKey(pair),
					progress,
					startFocus,
					endFocus,
					startScale,
					endScale,
				},
			};
		}
	}

	return null;
}

export function findDominantRegion(
	regions: ZoomRegion[],
	timeMs: number,
	options: DominantRegionOptions = {},
): {
	region: ZoomRegion | null;
	strength: number;
	zoomingOut: boolean;
	blendedScale: number | null;
	transition: ConnectedPanTransition | null;
	completedTransition?: ConnectedPanTransition;
} {
	const connectedPairs = options.connectZooms ? getConnectedRegionPairs(regions, options) : [];

	if (options.connectZooms) {
		const connectedTransition = getConnectedRegionTransition(timeMs, connectedPairs, options);
		if (connectedTransition) {
			return connectedTransition;
		}
	}

	const activeRegion = getActiveRegion(regions, timeMs, connectedPairs, options);
	return activeRegion
		? { ...activeRegion, transition: null }
		: { region: null, strength: 0, zoomingOut: false, blendedScale: null, transition: null };
}
