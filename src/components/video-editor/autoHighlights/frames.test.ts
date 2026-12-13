import { describe, expect, it } from "vitest";
import { planHighlightSamples } from "./frames";
import { getHighlightPalette, hasStableTextPatch, trackSpotlight } from "./vision";

describe("automatic highlight geometry", () => {
	it("maps edited clip timestamps back to the source and skips timeline gaps", () => {
		const [samples] = planHighlightSamples(
			[
				{ id: "later", startMs: 3000, endMs: 3750, speed: 1, sourceStartMs: 200 },
				{ id: "first", startMs: 0, endMs: 2000, speed: 2, sourceStartMs: 4000 },
			],
			60_000,
		);
		expect(samples.map(({ timeMs, sourceMs }) => [timeMs, sourceMs])).toEqual([
			[500, 5000],
			[1500, 7000],
			[3375, 575],
		]);
	});

	it("selects marker colors based on the pixels beneath a highlight", () => {
		const box = { x: 0, y: 0, width: 100, height: 100 };
		const canvas = (value: number) =>
			({
				width: 2,
				height: 2,
				getContext: () => ({
					getImageData: () => ({
						data: Uint8ClampedArray.from({ length: 16 }, () => value),
					}),
				}),
			}) as unknown as HTMLCanvasElement;
		expect(getHighlightPalette(canvas(24), box)).toBe("dark");
		expect(getHighlightPalette(canvas(240), box)).toBe("light");
		expect(hasStableTextPatch(canvas(24), canvas(25), box)).toBe(true);
		expect(hasStableTextPatch(canvas(24), canvas(240), box)).toBe(false);
	});

	it("rejects a spotlight when the surrounding shot changes", () => {
		const box = { x: 25, y: 25, width: 50, height: 50 };
		const anchor = new Uint8ClampedArray(128 * 80 * 4).fill(255);
		expect(trackSpotlight(anchor, anchor, box)).toEqual(box);
		expect(trackSpotlight(anchor, new Uint8ClampedArray(anchor.length), box)).toBeNull();
	});
});
