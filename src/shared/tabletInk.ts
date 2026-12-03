type TabletInkPoint =
	| [0, x: number, y: number, radius: number, color: number, strokeId?: number]
	| [1, x: number, y: number, radius: number];

type TabletAreaErase = [7, fromX: number, fromY: number, toX: number, toY: number, radius: number];

export type TabletInkEvent = TabletInkPoint | [2] | [6, strokeId: number] | TabletAreaErase;

export type TabletInkStatus = {
	enabled: boolean;
	connected: boolean;
	message?: string;
};

export type TabletInkViewport = { width: number; height: number };
export type TabletInkOverlayFrame = {
	events: readonly TabletInkEvent[];
	viewport?: TabletInkViewport;
};
export type TabletInkMessage =
	| TabletInkEvent
	| [3, width: number, height: number]
	| [4, ageMs: number, event: TabletInkEvent]
	| [5, clearRequestId: number];

export function mapTabletInkPoint(
	event: TabletInkPoint,
	width: number,
	height: number,
	viewport?: TabletInkViewport,
) {
	if (!viewport) return { x: event[1] * width, y: event[2] * height, r: event[3] * width };
	// Convert from the letterboxed Android viewport to Windows display coordinates.
	const scale = Math.min(viewport.width / width, viewport.height / height);
	const padX = (viewport.width - width * scale) / 2;
	const padY = (viewport.height - height * scale) / 2;
	return {
		x: (event[1] * viewport.width - padX) / scale,
		y: (event[2] * viewport.height - padY) / scale,
		r: (event[3] * viewport.width) / scale,
	};
}

export function parseTabletInkEvent(line: string): TabletInkMessage | undefined {
	try {
		const event: unknown = JSON.parse(line);
		if (!Array.isArray(event)) return;
		if (
			event[0] === 5 &&
			event.length === 2 &&
			Number.isSafeInteger(event[1]) &&
			event[1] > 0
		) {
			return [5, event[1]];
		}
		if (
			event[0] === 4 &&
			event.length === 3 &&
			Number.isInteger(event[1]) &&
			event[1] >= 0 &&
			event[1] <= 1000
		) {
			const timed = parseInkStroke(event[2]);
			if (timed) return [4, event[1], timed];
			return;
		}
		const [kind, width, height] = event;
		if (
			kind === 3 &&
			event.length === 3 &&
			Number.isInteger(width) &&
			Number.isInteger(height) &&
			width >= 64 &&
			width <= 16384 &&
			height >= 64 &&
			height <= 16384
		)
			return [3, width, height];
		return parseInkStroke(event);
	} catch {
		// Incomplete or invalid USB frames are ignored.
	}
}

function parseInkStroke(event: unknown): TabletInkEvent | undefined {
	if (!Array.isArray(event)) return;
	const [kind, x, y, radius, color] = event;
	if (kind === 2 && event.length === 1) return [2];
	if (kind === 6 && event.length === 2 && Number.isSafeInteger(x) && x > 0) return [6, x];
	if (kind === 7 && event.length === 6) {
		const size = event[5];
		if (
			[x, y, radius, color].every(
				(position) => typeof position === "number" && position >= 0 && position <= 1,
			) &&
			typeof size === "number" &&
			size > 0 &&
			size <= 0.1
		)
			return [7, x, y, radius, color, size];
		return;
	}
	if (
		typeof x !== "number" ||
		!(x >= 0 && x <= 1) ||
		typeof y !== "number" ||
		!(y >= 0 && y <= 1) ||
		typeof radius !== "number" ||
		!(radius > 0 && radius <= 0.1)
	)
		return;
	if (kind === 1 && event.length === 4) return [1, x, y, radius];
	if (
		kind === 0 &&
		(event.length === 5 || event.length === 6) &&
		Number.isInteger(color) &&
		color >= 0 &&
		color <= 0xffffff
	) {
		const id = event[5];
		if (event.length === 5) return [0, x, y, radius, color];
		if (Number.isSafeInteger(id) && id > 0) return [0, x, y, radius, color, id];
	}
}
