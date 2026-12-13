import type { HighlightBox, HighlightPalette } from "@/shared/autoHighlights";

function readPatch(frame: HTMLCanvasElement, box: HighlightBox) {
	const x = Math.floor((box.x * frame.width) / 100);
	const y = Math.floor((box.y * frame.height) / 100);
	const width = Math.max(1, Math.round((box.width * frame.width) / 100));
	const height = Math.max(1, Math.round((box.height * frame.height) / 100));
	return frame.getContext("2d")!.getImageData(x, y, width, height).data;
}

export function hasStableTextPatch(
	anchor: HTMLCanvasElement,
	current: HTMLCanvasElement,
	box: HighlightBox,
) {
	if (anchor.width !== current.width || anchor.height !== current.height) return false;
	const first = readPatch(anchor, box);
	const next = readPatch(current, box);
	let changed = 0;
	for (let offset = 0; offset < first.length; offset += 4) {
		if (
			Math.abs(first[offset] - next[offset]) +
				Math.abs(first[offset + 1] - next[offset + 1]) +
				Math.abs(first[offset + 2] - next[offset + 2]) >
			48
		)
			changed++;
	}
	return changed <= (first.length / 4) * 0.025;
}

export function getHighlightPalette(frame: HTMLCanvasElement, box: HighlightBox): HighlightPalette {
	const data = readPatch(frame, box);
	const luma: number[] = [];
	for (
		let offset = 0;
		offset < data.length;
		offset += 4 * Math.max(1, Math.floor(data.length / 1600))
	) {
		luma.push(0.2126 * data[offset] + 0.7152 * data[offset + 1] + 0.0722 * data[offset + 2]);
	}
	luma.sort((a, b) => a - b);
	return luma[Math.floor(luma.length / 2)] < 128 ? "dark" : "light";
}

const gridWidth = 128;
const gridHeight = 80;

export function createFrameFingerprinter() {
	const canvas = document.createElement("canvas");
	canvas.width = gridWidth;
	canvas.height = gridHeight;
	const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
	return (frame: HTMLCanvasElement) => {
		ctx.drawImage(frame, 0, 0, gridWidth, gridHeight);
		return ctx.getImageData(0, 0, gridWidth, gridHeight).data;
	};
}

export function frameChange(a: Uint8ClampedArray, b: Uint8ClampedArray) {
	let changed = 0;
	for (let offset = 0; offset < a.length; offset += 4) {
		if (
			Math.abs(a[offset] - b[offset]) +
				Math.abs(a[offset + 1] - b[offset + 1]) +
				Math.abs(a[offset + 2] - b[offset + 2]) >
			72
		)
			changed++;
	}
	return changed / (a.length / 4);
}

/** Snap only to edges with consistent contrast across most of the proposed card. */
export function alignSpotlightBox(frame: HTMLCanvasElement, box: HighlightBox) {
	const { width, height } = frame;
	const pixels = frame.getContext("2d")!.getImageData(0, 0, width, height).data;
	const edge = (horizontal: boolean, expected: number, from: number, to: number) => {
		const axis = horizontal ? height : width;
		const cross = horizontal ? width : height;
		const center = Math.round((expected / 100) * axis);
		const radius = Math.round(axis * 0.035);
		const start = Math.round(((from * 0.85 + to * 0.15) / 100) * cross);
		const end = Math.min(cross - 1, Math.round(((to * 0.85 + from * 0.15) / 100) * cross));
		let bestScore = 0.5;
		let best = expected;
		for (
			let at = Math.max(1, center - radius);
			at < Math.min(axis - 1, center + radius);
			at++
		) {
			let found = 0;
			let count = 0;
			for (
				let side = start;
				side <= end;
				side += Math.max(1, Math.floor((end - start) / 100))
			) {
				const before = 4 * (horizontal ? (at - 1) * width + side : side * width + at - 1);
				const after = 4 * (horizontal ? (at + 1) * width + side : side * width + at + 1);
				if (
					Math.abs(pixels[before] - pixels[after]) +
						Math.abs(pixels[before + 1] - pixels[after + 1]) +
						Math.abs(pixels[before + 2] - pixels[after + 2]) >
					30
				)
					found++;
				count++;
			}
			const score = found / count - (Math.abs(at - center) / Math.max(1, radius)) * 0.2;
			if (score <= bestScore) continue;
			bestScore = score;
			best = (at / axis) * 100;
		}
		return best;
	};
	const right = box.x + box.width;
	const bottom = box.y + box.height;
	const leftEdge = edge(false, box.x, box.y, bottom);
	const rightEdge = edge(false, right, box.y, bottom);
	const topEdge = edge(true, box.y, box.x, right);
	const bottomEdge = edge(true, bottom, box.x, right);
	return rightEdge - leftEdge > box.width * 0.65 && bottomEdge - topEdge > box.height * 0.65
		? { x: leftEdge, y: topEdge, width: rightEdge - leftEdge, height: bottomEdge - topEdge }
		: box;
}

export function makeTextTracker(anchor: HTMLCanvasElement, box: HighlightBox) {
	const { width, height } = anchor;
	const size = { width: box.width, height: box.height };
	const w = Math.max(1, Math.round((box.width / 100) * width));
	const h = Math.max(1, Math.round((box.height / 100) * height));
	const original = readPatch(anchor, box);
	const points: { x: number; y: number; r: number; g: number; b: number }[] = [];
	const stride = Math.max(1, Math.floor(Math.sqrt((w * h) / 320)));
	for (let y = 0; y < h - 1; y += stride) {
		for (let x = 0; x < w - 1; x += stride) {
			const offset = (y * w + x) * 4;
			const r = original[offset];
			const g = original[offset + 1];
			const b = original[offset + 2];
			const contrast = (i: number) =>
				Math.abs(original[i] - r) +
				Math.abs(original[i + 1] - g) +
				Math.abs(original[i + 2] - b);
			if (contrast(offset + 4) > 48 || contrast(offset + w * 4) > 48)
				points.push({ x, y, r, g, b });
		}
	}
	return (canvas: HTMLCanvasElement, last: HighlightBox): HighlightBox | null => {
		if (canvas.width !== width || canvas.height !== height) return null;
		if (points.length < 6) return hasStableTextPatch(anchor, canvas, box) ? box : null;
		const x = Math.floor((last.x / 100) * width);
		const y = Math.floor((last.y / 100) * height);
		const radius = Math.max(4, Math.round(height * 0.016));
		const left = Math.max(0, x - radius);
		const top = Math.max(0, y - radius);
		const right = Math.min(width, x + w + radius);
		const bottom = Math.min(height, y + h + radius);
		const scanWidth = right - left;
		const data = canvas.getContext("2d")!.getImageData(left, top, scanWidth, bottom - top).data;
		let best: HighlightBox | null = null;
		let bestScore = 26;
		const compare = (dx: number, dy: number) => {
			const px = x + dx - left;
			const py = y + dy - top;
			if (px < 0 || py < 0 || px + w > scanWidth || py + h > bottom - top) return;
			let difference = 0;
			for (const point of points) {
				const offset = ((py + point.y) * scanWidth + px + point.x) * 4;
				difference +=
					Math.abs(data[offset] - point.r) +
					Math.abs(data[offset + 1] - point.g) +
					Math.abs(data[offset + 2] - point.b);
			}
			const score = difference / (points.length * 3) + (Math.abs(dx) + Math.abs(dy)) * 0.3;
			if (score >= bestScore) return;
			bestScore = score;
			best = { ...size, x: ((x + dx) / width) * 100, y: ((y + dy) / height) * 100 };
		};
		compare(0, 0);
		if (bestScore < 8) return best;
		for (let dy = -radius; dy <= radius; dy++)
			for (let dx = -radius; dx <= radius; dx++) compare(dx, dy);
		return best;
	};
}

/** Follow small translations. End the callout when the source patch changes substantially. */
export function trackSpotlight(
	anchor: Uint8ClampedArray,
	current: Uint8ClampedArray,
	box: HighlightBox,
	near = box,
): HighlightBox | null {
	if (anchor === current) return box;
	const left = Math.floor((box.x * gridWidth) / 100);
	const top = Math.floor((box.y * gridHeight) / 100);
	const right = Math.min(gridWidth, Math.ceil(((box.x + box.width) * gridWidth) / 100));
	const bottom = Math.min(gridHeight, Math.ceil(((box.y + box.height) * gridHeight) / 100));
	let bestScore = 22;
	let best: HighlightBox | null = null;
	const shiftX = Math.round(((near.x - box.x) / 100) * gridWidth);
	const shiftY = Math.round(((near.y - box.y) / 100) * gridHeight);
	const steps = [0, -1, 1, -2, 2, -4, 4, -6, 6];
	for (const adjustX of steps) {
		for (const adjustY of steps) {
			const dx = shiftX + adjustX;
			const dy = shiftY + adjustY;
			const movedX = box.x + (dx / gridWidth) * 100;
			const movedY = box.y + (dy / gridHeight) * 100;
			if (movedX < 0 || movedY < 0 || movedX + box.width > 100 || movedY + box.height > 100)
				continue;
			let difference = 0;
			let pixels = 0;
			for (let y = top; y < bottom; y += 2) {
				for (let x = left; x < right; x += 2) {
					const source = (y * gridWidth + x) * 4;
					const offset = ((y + dy) * gridWidth + x + dx) * 4;
					for (let channel = 0; channel < 3; channel++)
						difference += Math.abs(
							anchor[source + channel] - current[offset + channel],
						);
					pixels++;
				}
			}
			const score = difference / (pixels * 3) + 0.5 * (Math.abs(adjustX) + Math.abs(adjustY));
			if (!adjustX && !adjustY && score < 3) return { ...box, x: movedX, y: movedY };
			if (score < bestScore) {
				bestScore = score;
				best = { ...box, x: movedX, y: movedY };
			}
		}
	}
	return best;
}
