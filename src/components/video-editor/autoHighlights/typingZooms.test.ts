import { expect, it } from "vitest";
import type { AutoHighlightSuggestion } from "@/shared/autoHighlights";
import { buildManualRecordingZoomRegions } from "../timeline/recordingZoomMarkers";
import { findDominantRegion } from "../videoPlayback/zoomRegionUtils";
import { planHighlightSamples } from "./frames";
import {
	getRecordedTypingRuns,
	joinNearbyTypingZooms,
	resolveTypingZooms,
	type TypingRun,
	typingCue,
} from "./typingZooms";

const crop = { x: 0.2, y: 0.1, width: 0.6, height: 0.8 };
const suggestion: Extract<AutoHighlightSuggestion, { kind: "typing-zoom" }> = {
	kind: "typing-zoom",
	startFrame: 0,
	anchorFrame: 0,
	endFrame: 1,
	target: "Typing",
	box: { x: 10, y: 10, width: 30, height: 20 },
	focusFrames: [
		{ frame: 0, cx: 0.5, cy: 0.5 },
		{ frame: 1, cx: 0.75, cy: 0.5 },
	],
};

it("prefers the native caret path, maps sped-up clips, and omits typing points from manual zooms", () => {
	const clips = [{ id: "clip", startMs: 0, endMs: 2000, sourceStartMs: 4000, speed: 2 }];
	const markers = [
		{ timeMs: 4100, cx: 0.5, cy: 0.5, typingCaret: true as const },
		{ timeMs: 4350, cx: 0.65, cy: 0.5, typingCaret: true as const },
	];
	expect(buildManualRecordingZoomRegions(markers, 6000)).toEqual([]);
	const [samples] = planHighlightSamples(clips, 8000);
	const runs = getRecordedTypingRuns(markers, clips, 8000, crop, []);
	expect(typingCue(samples[0], runs, crop)).toBe("Typing caret x=750, y=500");
	expect(resolveTypingZooms(suggestion, samples, runs, crop, [])).toEqual([
		{
			clipId: "clip",
			startMs: 50,
			endMs: 825,
			focus: { cx: 0.5, cy: 0.5 },
			focusPath: [
				{ offsetMs: 0, cx: 0.5, cy: 0.5 },
				{ offsetMs: 125, cx: 0.65, cy: 0.5 },
			],
		},
	]);
});

it("holds zoom strength and joins caret paths through a short pause in the same area", () => {
	const first = typingRun(0, 2000, 0.45);
	const next = typingRun(3000, 5000, 0.55);
	const joined = joinNearbyTypingZooms([next, first], crop, []);
	expect(joined).toHaveLength(1);
	const [zoom] = joined;
	expect(zoom).toMatchObject({ startMs: 0, endMs: 5000 });
	expect(zoom.focusPath.map((point) => point.offsetMs)).toEqual([
		0, 1600, 2840, 2920, 3000, 4600,
	]);
	const region = { ...zoom, id: "zoom", depth: 2 as const, focusSpace: "source" as const };
	expect(findDominantRegion([region], 2500).strength).toBe(1);
	expect(findDominantRegion([region], 3350).strength).toBe(1);
});

it("keeps separate zooms across cuts, long pauses, distant targets, and a reserved span", () => {
	const first = typingRun(0, 2000, 0.45);
	const next = typingRun(3000, 5000, 0.55);
	expect(joinNearbyTypingZooms([first, { ...next, clipId: "other" }], crop, [])).toHaveLength(2);
	expect(joinNearbyTypingZooms([first, typingRun(4000, 6000, 0.55)], crop, [])).toHaveLength(2);
	expect(joinNearbyTypingZooms([first, typingRun(3000, 5000, 0.76)], crop, [])).toHaveLength(2);
	expect(
		joinNearbyTypingZooms([first, next], crop, [{ startMs: 2200, endMs: 2600 }]),
	).toHaveLength(2);
});

function typingRun(startMs: number, endMs: number, cx: number): TypingRun {
	const focus = { cx, cy: 0.5 };
	return {
		clipId: "clip",
		startMs,
		endMs,
		focus,
		focusPath: [
			{ ...focus, offsetMs: 0 },
			{ ...focus, offsetMs: endMs - startMs - 400 },
		],
	};
}

it("maps Gemini's cropped positions back to source and never follows through an edit cut", () => {
	const [samples] = planHighlightSamples([], 2000);
	const [zoom] = resolveTypingZooms(suggestion, samples, [], crop, []);
	expect(zoom).toMatchObject({ startMs: 0, endMs: 2000, focus: { cx: 0.5, cy: 0.5 } });
	expect(zoom.focusPath[1].cx).toBeCloseTo(0.65);
	expect(
		resolveTypingZooms(
			suggestion,
			[samples[0], { ...samples[1], clipId: "new" }],
			[],
			crop,
			[],
		),
	).toEqual([]);
});
