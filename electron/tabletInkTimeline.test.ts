import { describe, expect, it, vi } from "vitest";
import {
	appendTabletInkTimeline,
	beginTabletInkTimeline,
	renderTabletInkAss,
	takeTabletInkTimeline,
} from "./tabletInkTimeline";

describe("timed Tablet pen ink", () => {
	it("uses pen sample times for points delivered together over USB", () => {
		const now = vi.spyOn(performance, "now").mockReturnValue(1000);
		try {
			beginTabletInkTimeline({ events: [] });
			appendTabletInkTimeline([0, 0.2, 0.5, 0.002, 0xff0000], 1125);
			appendTabletInkTimeline([1, 0.4, 0.5, 0.002], 1165);
			const events = takeTabletInkTimeline()!;
			expect(events.map(({ time }) => time)).toEqual([125, 165]);
			const subtitles = renderTabletInkAss(events, 1920, 1080, 1);
			expect(subtitles).toContain("0:00:00.14,0:00:01.00");
			expect(subtitles).toContain("0:00:00.15,0:00:01.00");
		} finally {
			now.mockRestore();
		}
	});
	it("aligns strokes to a 16:9 screen duplicated on a 16:10 tablet", () => {
		const ass = renderTabletInkAss(
			[
				{
					time: 500,
					event: [0, 0.5, 0.14, 0.002, 0xed343b],
					viewport: { width: 2560, height: 1600 },
				},
			],
			1920,
			1080,
			2,
		);
		expect(ass).toContain("m 964 108");
	});
	it("removes each stroke at Clear and keeps subsequent strokes", () => {
		const ass = renderTabletInkAss(
			[
				{ time: 900, event: [0, 0.3, 0.4, 0.002, 0x9d5bec] },
				{ time: 1040, event: [1, 0.35, 0.45, 0.003] },
				{ time: 1600, event: [2] },
				{ time: 2200, event: [0, 0.5, 0.6, 0.003, 0xed343b] },
			],
			2560,
			1600,
			4,
		);
		expect(ass).toContain("PlayResX: 2560\nPlayResY: 1600");
		expect(ass).toContain("0:00:00.90,0:00:01.60");
		expect(ass).toContain("0:00:01.04,0:00:01.60");
		expect(ass).toContain("0:00:02.20,0:00:04.00");
		expect(ass).toContain("\\1c&Hec5b9d&");
		expect(ass).toContain("\\1c&H3b34ed&");
	});

	it("omits touches after the saved video ends", () => {
		expect(
			renderTabletInkAss([{ time: 3000, event: [0, 0.5, 0.6, 0.003, 0] }], 2560, 1600, 2),
		).toBeUndefined();
	});

	it("ends only the erased stroke at the time the eraser touches it", () => {
		const ass = renderTabletInkAss(
			[
				{ time: 100, event: [0, 0.2, 0.3, 0.003, 0xff0000, 1] },
				{ time: 120, event: [1, 0.25, 0.35, 0.003] },
				{ time: 1000, event: [0, 0.2, 0.6, 0.002, 0xff0000, 2] },
				{ time: 1500, event: [6, 1] },
				{ time: 1900, event: [6, 1] },
			],
			1920,
			1080,
			3,
		);
		expect(ass).toContain("0:00:00.10,0:00:01.50");
		expect(ass).toContain("0:00:00.12,0:00:01.50");
		expect(ass).toContain("0:00:01.00,0:00:03.00");
	});

	it("clips existing ink when using the partial eraser and leaves later ink intact", () => {
		const ass = renderTabletInkAss(
			[
				{ time: 100, event: [0, 0.2, 0.3, 0.003, 0xff0000, 1] },
				{ time: 120, event: [1, 0.8, 0.3, 0.003] },
				{ time: 600, event: [7, 0.5, 0.27, 0.5, 0.33, 0.01] },
				{ time: 800, event: [0, 0.5, 0.3, 0.002, 0x00ff00, 2] },
				{ time: 1200, event: [6, 1] },
			],
			1600,
			900,
			2,
		);
		expect(ass).toContain("Dialogue: 0,0:00:00.10,0:00:00.60");
		expect(ass).toMatch(/Dialogue: 0,0:00:00\.60,0:00:01\.20[^\n]*\\iclip/);
		expect(
			ass?.split("\n").find((line) => line.startsWith("Dialogue: 1,0:00:00.80")),
		).not.toContain("\\iclip");
	});
});
