import { expect, it, vi } from "vitest";

vi.mock("electron", () => ({ ipcMain: {} }));
vi.mock("../../trustedRenderer", () => ({}));

const { parseHighlightSuggestions } = await import("./autoHighlights");

it("retains only valid caret positions in the selected typing range", () => {
	const [suggestion] = parseHighlightSuggestions(
		[
			{
				kind: "typing-zoom",
				startFrame: 1,
				anchorFrame: 1,
				endFrame: 2,
				target: "Typing",
				box: [100, 100, 400, 400],
				focusFrames: [
					[0, 400, 450],
					[2, 500, 450],
					[1, 300, 450],
					[2, 1100, 600],
				],
			},
		],
		3,
	);
	expect(suggestion).toMatchObject({
		kind: "typing-zoom",
		focusFrames: [
			{ frame: 1, cx: 0.3, cy: 0.45 },
			{ frame: 2, cx: 0.5, cy: 0.45 },
		],
	});
});

it("validates model frame references and converts coordinates to annotation percentages", () => {
	const valid = {
		kind: "text-highlight",
		startFrame: 0,
		anchorFrame: 1,
		endFrame: 2,
		target: "₹4,500",
		narrationCue: 3,
		box: [200, 150, 300, 550],
	};
	expect(
		parseHighlightSuggestions(
			[valid, { ...valid, endFrame: 3 }, { ...valid, box: [200, 150, 100, 550] }],
			3,
		),
	).toEqual([
		{
			...valid,
			box: { x: 15, y: 20, width: 40, height: 10 },
		},
	]);
});
