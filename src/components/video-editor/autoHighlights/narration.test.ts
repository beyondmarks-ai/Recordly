import { expect, it } from "vitest";
import type { AnnotationRegion, CaptionCue } from "../types";
import { limitHighlightToNarration, narrationForSample } from "./narration";

const sample = { startMs: 2000, endMs: 3000, timeMs: 2500, sourceMs: 2500, clipId: "clip" };
const cue = { id: "pricing", text: "Sol costs two dollars", startMs: 2400, endMs: 2600 };

it("sends a timed narration cue and constrains the highlight to its spoken window", () => {
	const exposed = new Map<number, CaptionCue>();
	expect(narrationForSample(sample, [cue], [], exposed)).toContain("Narration cue 1");
	expect(exposed.get(1)).toBe(cue);
	expect(limitHighlightToNarration(sample, cue)).toMatchObject({ startMs: 2220, endMs: 2950 });
	expect(limitHighlightToNarration({ ...sample, startMs: 4000, endMs: 5000 }, cue)).toBeNull();
});

it("does not expose narration in a masked sampling window", () => {
	const exposed = new Map<number, CaptionCue>();
	const mask = { startMs: 2200, endMs: 2300 } as AnnotationRegion;
	expect(narrationForSample(sample, [cue], [mask], exposed)).toBe("");
	expect(exposed.size).toBe(0);
});
