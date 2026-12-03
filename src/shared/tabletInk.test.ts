import { describe, expect, it } from "vitest";
import { parseTabletInkEvent } from "./tabletInk";

describe("tablet ink USB input", () => {
	it("accepts pressure-scaled stroke starts, points, and clear events", () => {
		expect(parseTabletInkEvent("[0,0.25,0.7,0.0012,15545403]")).toEqual([
			0, 0.25, 0.7, 0.0012, 15545403,
		]);
		expect(parseTabletInkEvent("[1,1,0,0.001]")).toEqual([1, 1, 0, 0.001]);
		expect(parseTabletInkEvent("[2]")).toEqual([2]);
		expect(parseTabletInkEvent("[3,2560,1600]")).toEqual([3, 2560, 1600]);
		expect(parseTabletInkEvent("[4,24,[1,1,0,0.001]]")).toEqual([4, 24, [1, 1, 0, 0.001]]);
		expect(parseTabletInkEvent("[5,1760000000000]")).toEqual([5, 1760000000000]);
		expect(parseTabletInkEvent("[0,0.25,0.7,0.0012,15545403,11]")).toEqual([
			0, 0.25, 0.7, 0.0012, 15545403, 11,
		]);
		expect(parseTabletInkEvent("[4,4,[6,11]]")).toEqual([4, 4, [6, 11]]);
		expect(parseTabletInkEvent("[4,4,[7,0.4,0.5,0.5,0.5,0.01]]")).toEqual([
			4,
			4,
			[7, 0.4, 0.5, 0.5, 0.5, 0.01],
		]);
	});

	it.each([
		"",
		"[",
		"{}",
		"[2,1]",
		"[1,-0.1,0.5,0.001]",
		"[1,0.5,0.5,1e99]",
		"[0,0.5,0.5,0.001,-1]",
		"[4,-1,[2]]",
		"[4,24,[3,2560,1600]]",
		"[5,0]",
		"[5,9007199254740992]",
		"[6,-1]",
		"[7,0.5,0.5,1.1,0.5,0.001]",
		"[7,0.5,0.5,0.5,0.5,0]",
		"[0,0.25,0.7,0.0012,15545403,0]",
	])("rejects an invalid frame %s", (frame) =>
		expect(parseTabletInkEvent(frame)).toBeUndefined());
});
