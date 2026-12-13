import { expect, it } from "vitest";
import { normalizeProjectTimeline } from "../projectTimelineNormalization";
import { DEFAULT_CROP_REGION } from "../types";
import { findDominantRegion } from "../videoPlayback/zoomRegionUtils";
import type { Candidate } from "./verification";
import { planAutoZooms } from "./zoomPlanning";

const clip = { id: "clip", startMs: 0, endMs: 9000, speed: 1 };
const input: Parameters<typeof planAutoZooms>[0] = {
	typing: [],
	cursor: [],
	highlights: [],
	clips: [clip],
	clipBounds: new Map([[clip.id, clip]]),
	sourceDurationMs: 9000,
	crop: DEFAULT_CROP_REGION,
	masks: [],
	existingZooms: [],
};

function price(startMs: number, endMs: number, x = 20, y = 60): Candidate {
	return {
		startMs,
		endMs,
		clipId: clip.id,
		content: "$2",
		type: "text-highlight",
		position: { x, y },
		size: { width: 5, height: 4 },
	};
}

it("holds one zoom on nearby highlighted prices and releases inside the clip", () => {
	const crop = { x: 0.1, y: 0.2, width: 0.8, height: 0.6 };
	const [zoom] = planAutoZooms({
		...input,
		crop,
		highlights: [price(3200, 4200, 25, 72), price(2000, 2600)],
	});
	expect(zoom).toMatchObject({
		autoZoom: "subject",
		startMs: 1730,
		endMs: 4560,
		depth: 2,
		mode: "manual",
	});
	expect(zoom.focus.cx).toBeCloseTo(0.3);
	expect(zoom.focus.cy).toBeCloseTo(0.608);
	const region = { ...zoom, id: "zoom-1", focusSpace: "source" as const };
	expect(findDominantRegion([region], 2970, { sourceCrop: crop }).strength).toBe(1);
	expect(findDominantRegion([region], 4600, { sourceCrop: crop }).strength).toBe(0);
	expect(
		planAutoZooms({
			...input,
			highlights: [price(2300, 3600)],
			clipBounds: new Map([[clip.id, { ...clip, endMs: 3600 }]]),
		})[0].endMs,
	).toBe(3600);
});

it("uses click zooms and respects a manual zoom or mask covering a subject", () => {
	const existing = {
		id: "manual",
		startMs: 5000,
		endMs: 6200,
		focus: { cx: 0.4, cy: 0.5 },
		depth: 2 as const,
	};
	const zooms = planAutoZooms({
		...input,
		cursor: [{ interactionType: "click", timeMs: 1800, cx: 0.3, cy: 0.3 }],
		highlights: [price(1700, 2200), price(5100, 5900), price(7500, 8700)],
		existingZooms: [existing],
		masks: [{ startMs: 7300, endMs: 8800 }],
	});
	expect(zooms).toHaveLength(1);
	expect(zooms[0]).toMatchObject({ startMs: 800, endMs: 2800, autoZoom: "click" });
});

it("preserves toolbar zoom provenance and migrates old typing zooms when a project loads", () => {
	const stored = {
		id: "zoom",
		startMs: 1000,
		endMs: 2000,
		depth: 2 as const,
		focus: { cx: 0.5, cy: 0.5 },
	};
	const old = { ...stored, autoTyping: true };
	const { normalizedZoomRegions } = normalizeProjectTimeline({
		zoomRegions: [
			old,
			{ ...stored, id: "subject", autoZoom: "subject" },
			{ ...stored, id: "manual" },
		],
	});
	expect(normalizedZoomRegions.map((zoom) => zoom.autoZoom)).toEqual([
		"typing",
		"subject",
		undefined,
	]);
});
