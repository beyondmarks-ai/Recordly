import { expect, test } from "@playwright/test";
import type { HighlightFrames } from "../../src/components/video-editor/autoHighlights/frames";
import { installDesktopBridge, installDesktopBridgeOverrides } from "./bridge";

test("automatic highlighting shows activity while Gemini is pending and clears it on cancel", async ({
	page,
}) => {
	await installDesktopBridge(page, "filmstrip.mp4");
	await installDesktopBridgeOverrides(page, () => {
		window.electronAPI.analyzeAutoHighlights = () =>
			new Promise((resolve) => {
				window.addEventListener(
					"recordly-test-cancel-highlight",
					() => resolve({ success: false, error: "Cancelled" }),
					{ once: true },
				);
			});
		window.electronAPI.cancelAutoHighlightAnalysis = () => {
			window.dispatchEvent(new Event("recordly-test-cancel-highlight"));
		};
	});
	await page.goto("/?windowType=editor");
	const start = page.getByRole("button", { name: "Auto", exact: true });
	await expect(start).toBeEnabled({ timeout: 30_000 });
	await start.click();
	const progress = page.getByRole("progressbar", { name: "Auto", exact: true });
	const status = page.getByText("Waiting for Gemini", { exact: true });
	await expect(status).toBeVisible({
		timeout: 30_000,
	});
	const value = Number(await progress.getAttribute("aria-valuenow"));
	expect(value).toBeGreaterThan(0);
	expect(value).toBeLessThan(100);
	const clock = progress.locator("..").getByText(/^0:(?!00)\d\d$/, { exact: true });
	await expect(clock).toBeVisible();
	const panelBounds = (await progress.locator("..").boundingBox())!;
	const previewBounds = (await page.locator(".editor-preview-stage").boundingBox())!;
	expect(panelBounds.y + panelBounds.height).toBeLessThanOrEqual(previewBounds.y);
	expect(
		await status.evaluate((element) => {
			const { x, y, width, height } = element.getBoundingClientRect();
			return element.contains(document.elementFromPoint(x + width / 2, y + height / 2));
		}),
	).toBe(true);
	await page.getByRole("button", { name: "Cancel Auto", exact: true }).click();
	await expect(progress).toHaveCount(0);
	await expect(start).toBeEnabled();
});

test("Auto joins nearby typing zooms and adds a spotlight in one undoable edit", async ({
	page,
}) => {
	await installDesktopBridge(page, "filmstrip.mp4");
	await installDesktopBridgeOverrides(page, () => {
		window.electronAPI.analyzeAutoHighlights = async (frames) => {
			const at = (ms: number) =>
				frames.findIndex(({ timeMs }) => Math.floor(timeMs / 1000) === ms / 1000);
			const focus = (start: number, end: number, cx: number, cy: number) =>
				frames.flatMap((_, frame) =>
					frame >= at(start) && frame <= at(end)
						? [{ frame, cx: cx + 0.02 * (frame - at(start)), cy }]
						: [],
				);
			return {
				success: true,
				suggestions: [
					{
						kind: "typing-zoom",
						startFrame: at(0),
						anchorFrame: at(0),
						endFrame: at(1000),
						target: "Typing",
						box: { x: 20, y: 30, width: 20, height: 10 },
						focusFrames: focus(0, 1000, 0.25, 0.35),
					},
					{
						kind: "typing-zoom",
						startFrame: at(3000),
						anchorFrame: at(3000),
						endFrame: at(4000),
						target: "Typing",
						box: { x: 30, y: 30, width: 20, height: 10 },
						focusFrames: focus(3000, 4000, 0.37, 0.36),
					},
					{
						kind: "spotlight",
						startFrame: at(3000),
						anchorFrame: at(3000),
						endFrame: at(3000),
						target: "Panel",
						box: { x: 30, y: 30, width: 40, height: 40 },
					},
				],
			};
		};
	});
	await page.goto("/?windowType=editor");
	const auto = page.getByRole("button", { name: "Auto", exact: true });
	await expect(auto).toBeEnabled({ timeout: 30_000 });
	await auto.click();
	const zoom = page.locator('[data-variant="zoom"]');
	const annotation = page.locator('[data-variant="annotation"]');
	await expect(zoom).toHaveCount(1, { timeout: 20_000 });
	await expect(zoom).toHaveAttribute("data-start-ms", "0");
	await expect(zoom).toHaveAttribute("data-end-ms", "5000");
	await expect(annotation).toHaveCount(1);
	await page.getByRole("button", { name: "Undo", exact: true }).click();
	await expect(zoom).toHaveCount(0);
	await expect(annotation).toHaveCount(0);
});

test("Auto grounds visual highlights in word timestamps and ends at a video frame", async ({
	page,
}) => {
	await installDesktopBridge(page, "filmstrip.mp4");
	await installDesktopBridgeOverrides(page, () => {
		window.electronAPI.prepareAutoNarration = async () => ({
			success: true,
			cues: [
				{
					id: "pricing",
					text: "Sol costs two dollars",
					startMs: 2100,
					endMs: 2750,
					words: [
						{ text: "Sol", startMs: 2300, endMs: 2450 },
						{ text: "costs", startMs: 2450, endMs: 2500 },
						{ text: "two", startMs: 2500, endMs: 2600 },
						{ text: "dollars", startMs: 2600, endMs: 2750 },
					],
				},
			],
		});
		window.electronAPI.analyzeAutoHighlights = async (frames) => {
			document.documentElement.dataset.testNarration = frames
				.map((frame) => frame.cue)
				.join(" ");
			const box = { x: 30, y: 30, width: 40, height: 40 };
			const anchor = frames.findIndex(({ cue }) => cue.includes("Narration cue 1"));
			return {
				success: true,
				suggestions: [
					{
						kind: "spotlight",
						startFrame: 0,
						anchorFrame: 0,
						endFrame: 0,
						target: "Unrelated visible card",
						box,
					},
					{
						kind: "spotlight",
						startFrame: anchor,
						anchorFrame: anchor,
						endFrame: anchor,
						target: "Sol",
						box,
						narrationCue: 1,
						spokenPhrase: "Sol",
					},
				],
			};
		};
	});
	await page.goto("/?windowType=editor");
	const auto = page.getByRole("button", { name: "Auto", exact: true });
	await expect(auto).toBeEnabled({ timeout: 30_000 });
	await auto.click();
	await expect(page.locator("html")).toHaveAttribute(
		"data-test-narration",
		/Narration cue 1.*Sol costs two dollars/,
	);
	const highlight = page.locator('[data-variant="annotation"]');
	await expect(highlight).toHaveCount(1);
	await expect(highlight).toContainText("Sol");
	await expect(highlight).toHaveAttribute("data-start-ms", "2200");
	await expect(highlight).toHaveAttribute("data-end-ms", "2900");
	const zoom = page.locator('[data-variant="zoom"]');
	await expect(zoom).toHaveCount(1);
	await expect(zoom).toHaveAttribute("data-start-ms", "1930");
	await expect(zoom).toHaveAttribute("data-end-ms", "3260");
	await page.getByRole("button", { name: "Undo", exact: true }).click();
	await expect(zoom).toHaveCount(0);
	await expect(highlight).toHaveCount(0);
});

test("Auto uses recorded typing even when Gemini omits the typing suggestion", async ({ page }) => {
	await installDesktopBridge(page, "filmstrip.mp4");
	await installDesktopBridgeOverrides(page, () => {
		window.electronAPI.getCursorTelemetry = async () => ({
			success: true,
			samples: [],
			recordingZoomMarkers: [
				{ timeMs: 1100, cx: 0.4, cy: 0.5, typingCaret: true },
				{ timeMs: 1450, cx: 0.5, cy: 0.5, typingCaret: true },
				{ timeMs: 1800, cx: 0.55, cy: 0.5, typingCaret: true },
			],
		});
		window.electronAPI.analyzeAutoHighlights = async (frames) => {
			document.documentElement.dataset.testCaretSent = String(
				frames.some(({ cue }) => cue.includes("Typing caret")),
			);
			return { success: true, suggestions: [] };
		};
	});
	await page.goto("/?windowType=editor");
	const auto = page.getByRole("button", { name: "Auto", exact: true });
	await expect(auto).toBeEnabled({ timeout: 30_000 });
	await auto.click();
	await expect(page.locator("html")).toHaveAttribute("data-test-caret-sent", "true");
	const zoom = page.locator('[data-variant="zoom"]');
	await expect(zoom).toHaveCount(1);
	await expect(zoom).toHaveAttribute("data-start-ms", "1100");
	await expect(zoom).toHaveAttribute("data-end-ms", "2450");
});

test("tracks the intended duplicate price through trimmed, sped-up variable-rate video", async ({
	page,
}) => {
	await installDesktopBridge(page, "filmstrip.mp4");
	await page.goto("/?windowType=editor");
	const result = await page.evaluate(async () => {
		const bundle = "/node_modules/mediabunny/dist/bundles/mediabunny.mjs";
		const framesModule = "/src/components/video-editor/autoHighlights/frames.ts";
		const verificationModule = "/src/components/video-editor/autoHighlights/verification.ts";
		const { Output, WebMOutputFormat, BufferTarget, VideoSampleSource, VideoSample } =
			await import(bundle);
		const { withHighlightFrames } = await import(framesModule);
		const { verifyHighlight } = await import(verificationModule);
		const target = new BufferTarget();
		const output = new Output({ format: new WebMOutputFormat(), target });
		const video = new VideoSampleSource({ codec: "vp8", bitrate: 2_000_000 });
		output.addVideoTrack(video);
		await output.start();
		const canvas = document.createElement("canvas");
		canvas.width = 640;
		canvas.height = 360;
		const ctx = canvas.getContext("2d")!;
		const timestamps = [0, 0.13, 0.207, 0.281, 0.45, 0.61, 0.79, 0.91];
		for (let i = 0; i < timestamps.length - 1; i++) {
			ctx.fillStyle = "#f7f7f7";
			ctx.fillRect(0, 0, canvas.width, canvas.height);
			ctx.fillStyle = "#212530";
			ctx.fillRect(340, 65, 255, 200);
			ctx.font = "bold 40px Arial";
			ctx.fillStyle = "#121212";
			ctx.fillText("$2", 119, 151);
			if (i >= 1 && i <= 3) {
				ctx.fillStyle = "#fafafa";
				ctx.fillText("$2", 385 + (i - 1) * 3, 144 + (i - 1) * 2);
			}
			const sample = new VideoSample(canvas, {
				timestamp: timestamps[i],
				duration: timestamps[i + 1] - timestamps[i],
			});
			await video.add(sample);
			sample.close();
		}
		await output.finalize();
		const url = URL.createObjectURL(new Blob([target.buffer], { type: "video/webm" }));
		const abort = new AbortController();
		const clip = { id: "clip", startMs: 1500, endMs: 1900, sourceStartMs: 100, speed: 2 };
		try {
			const roi = (text: string, x: number, y: number, width: number, height: number) => ({
				text,
				score: 0.99,
				poly: [
					[x, y],
					[x + width, y],
					[x + width, y + height],
					[x, y + height],
				],
			});
			return await withHighlightFrames(
				url,
				{ x: 0, y: 0, width: 1, height: 1 },
				[clip],
				910,
				[],
				abort.signal,
				async (frames: HighlightFrames) => {
					const frameTimes: number[] = [];
					await frames.scan(
						{ ...clip, clipId: clip.id },
						320,
						(frame: { startMs: number }) => frameTimes.push(frame.startMs),
					);
					const highlights = await verifyHighlight({
						suggestion: {
							kind: "text-highlight",
							target: "$2",
							owner: "Astra",
							startFrame: 0,
							anchorFrame: 0,
							endFrame: 0,
							box: { x: 17, y: 32, width: 8, height: 12 },
						},
						clip,
						samples: [
							{
								clipId: clip.id,
								startMs: clip.startMs,
								endMs: clip.endMs,
								timeMs: 1560,
								sourceMs: 220,
							},
						],
						frames,
						masks: [],
						recognize: async () => [
							roi("Sol", 118, 75, 44, 28),
							roi("Astra", 385, 75, 58, 28),
							roi("$2", 119, 118, 45, 37),
							roi("$2", 388, 113, 45, 37),
						],
						requireIntent: false,
					});
					return { frameTimes, highlight: highlights[0] };
				},
			);
		} finally {
			URL.revokeObjectURL(url);
		}
	});
	expect(result.frameTimes).toEqual([1500, 1515, 1553.5, 1590.5, 1675, 1755, 1845]);
	expect(result.highlight).toMatchObject({
		startMs: 1515,
		endMs: 1675,
		highlightPalette: "dark",
	});
	expect(result.highlight.position.x).toBeGreaterThan(55);
	expect(result.highlight.highlightPath.length).toBeGreaterThan(1);
});

test("draws a spotlight and an inline marker on a recorded frame", async ({ page }) => {
	await installDesktopBridge(page, "filmstrip.mp4");
	await page.goto("/?windowType=editor");
	const spotlight = page.getByRole("button", { name: "Spotlight Highlight", exact: true });
	const marker = page.getByRole("button", { name: "Inline Text Highlight", exact: true });
	const surface = page.locator("[data-highlight-selection]");
	await expect(spotlight).toBeEnabled({ timeout: 20_000 });

	await spotlight.click();
	await expect(surface).toBeFocused();
	await page.keyboard.press("Escape");
	await expect(spotlight).toBeFocused();
	await expect(surface).toHaveCount(0);

	await spotlight.click();
	const frame = (await surface.boundingBox())!;
	await page.mouse.move(frame.x + frame.width * 0.4, frame.y + frame.height * 0.4);
	await page.mouse.down();
	await page.mouse.move(frame.x + frame.width * 0.65, frame.y + frame.height * 0.75, {
		steps: 5,
	});
	await page.mouse.up();
	await expect(surface).toHaveCount(0);
	const drawn = page.locator("[data-spotlight-highlight]");
	await expect(drawn).toBeVisible();
	const bounds = (await drawn.boundingBox())!;
	expect(Math.abs(bounds.width - frame.width * 0.25)).toBeLessThan(2);
	expect(Math.abs(bounds.height - frame.height * 0.35)).toBeLessThan(2);

	await marker.click();
	await expect(surface).toBeFocused();
	await page.keyboard.press("Enter");
	await expect(page.locator("[data-inline-text-highlight]")).toBeVisible();
	await expect(page.locator('[data-variant="annotation"]')).toHaveCount(2);
	await page.getByRole("button", { name: "Undo", exact: true }).click();
	await expect(page.locator("[data-inline-text-highlight]")).toHaveCount(0);
	await expect(drawn).toBeVisible();
});
