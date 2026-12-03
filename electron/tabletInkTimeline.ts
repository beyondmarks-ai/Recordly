import {
	mapTabletInkPoint,
	type TabletInkEvent,
	type TabletInkViewport,
} from "../src/shared/tabletInk";

type TimedInk = { time: number; event: TabletInkEvent; viewport?: TabletInkViewport };
type InkSnapshot = { events: readonly TabletInkEvent[]; viewport?: TabletInkViewport };
type Timeline = {
	start: number;
	pausedAt?: number;
	pausedFor: number;
	events: TimedInk[];
	viewport?: TabletInkViewport;
};
let recording: Timeline | undefined;

export function beginTabletInkTimeline(snapshot: InkSnapshot | undefined) {
	recording = snapshot
		? {
				start: performance.now(),
				pausedFor: 0,
				viewport: snapshot.viewport,
				events: snapshot.events.map((event) => ({
					time: 0,
					event,
					viewport: snapshot.viewport,
				})),
			}
		: undefined;
}

export function setTabletInkTimelineViewport(viewport: TabletInkViewport) {
	if (recording) recording.viewport = viewport;
}

export function appendTabletInkTimeline(event: TabletInkEvent, sampledAt = performance.now()) {
	if (!recording || recording.pausedAt !== undefined) return;
	const previous = recording.events[recording.events.length - 1];
	recording.events.push({
		event,
		time: Math.max(previous?.time ?? 0, sampledAt - recording.start - recording.pausedFor),
		viewport: recording.viewport,
	});
}

export function pauseTabletInkTimeline() {
	if (recording && recording.pausedAt === undefined) recording.pausedAt = performance.now();
}

export function resumeTabletInkTimeline(snapshot: InkSnapshot | undefined) {
	if (!recording || recording.pausedAt === undefined) return;
	recording.pausedFor += performance.now() - recording.pausedAt;
	recording.pausedAt = undefined;
	if (snapshot?.viewport) recording.viewport = snapshot.viewport;
	appendTabletInkTimeline([2]);
	for (const event of snapshot?.events ?? []) appendTabletInkTimeline(event);
}

export function takeTabletInkTimeline() {
	const events = recording?.events;
	recording = undefined;
	return events?.some(({ event }) => event[0] === 0) ? events : undefined;
}

type Point = ReturnType<typeof mapTabletInkPoint>;

export const TABLET_INK_RECORDING_FPS = 60;

type AssStroke = {
	color: string;
	layer: number;
	end?: number;
	groups: string[][];
	cuts: { time: number; shapes: string[] }[];
	left: number;
	top: number;
	right: number;
	bottom: number;
};

function formatTime(centiseconds: number) {
	const pad = (value: number) => String(value).padStart(2, "0");
	return `${Math.floor(centiseconds / 360_000)}:${pad(Math.floor(centiseconds / 6000) % 60)}:${pad(Math.floor(centiseconds / 100) % 60)}.${pad(centiseconds % 100)}`;
}

function coordinates(x: number, y: number) {
	return `${Math.round(x)} ${Math.round(y)}`;
}

function dot({ x, y, r }: Point) {
	const c = r * 0.55228475;
	return `m ${coordinates(x + r, y)} b ${coordinates(x + r, y + c)} ${coordinates(x + c, y + r)} ${coordinates(x, y + r)} ${coordinates(x - c, y + r)} ${coordinates(x - r, y + c)} ${coordinates(x - r, y)} ${coordinates(x - r, y - c)} ${coordinates(x - c, y - r)} ${coordinates(x, y - r)} ${coordinates(x + c, y - r)} ${coordinates(x + r, y - c)} ${coordinates(x + r, y)}`;
}

function segment(from: Point, to: Point) {
	const dx = to.x - from.x;
	const dy = to.y - from.y;
	const length = Math.hypot(dx, dy);
	if (!length) return "";
	const nx = -dy / length;
	const ny = dx / length;
	return `m ${coordinates(from.x - nx * from.r, from.y - ny * from.r)} l ${coordinates(to.x - nx * to.r, to.y - ny * to.r)} ${coordinates(to.x + nx * to.r, to.y + ny * to.r)} ${coordinates(from.x + nx * from.r, from.y + ny * from.r)}`;
}

export function renderTabletInkAss(
	events: TimedInk[],
	width: number,
	height: number,
	durationSeconds: number,
) {
	const finish = Math.ceil(durationSeconds * 100);
	const output: string[] = [];
	let group: { start: number; stroke: AssStroke; paths: string[] }[] = [];
	const strokes: AssStroke[] = [];
	const identifiedStrokes = new Map<number, AssStroke>();
	let stroke: AssStroke | undefined;
	let previous: Point | undefined;
	let previousTime = 0;
	const toCentiseconds = (time: number) => Math.min(finish, Math.max(0, Math.floor(time / 10)));
	const addPoint = (point: Point, time: number, ink: AssStroke) => {
		const start = toCentiseconds(time);
		let entry = group[group.length - 1];
		if (!entry || entry.start !== start || entry.stroke !== ink) {
			entry = { start, stroke: ink, paths: [] };
			group.push(entry);
			ink.groups.push(entry.paths);
		}
		if (previous) entry.paths.push(segment(previous, point));
		entry.paths.push(dot(point));
		ink.left = Math.min(ink.left, point.x - point.r);
		ink.top = Math.min(ink.top, point.y - point.r);
		ink.right = Math.max(ink.right, point.x + point.r);
		ink.bottom = Math.max(ink.bottom, point.y + point.r);
		previous = point;
		previousTime = time;
	};
	const emit = (ink: AssStroke, start: number, end: number, shape: string, clip = "") => {
		if (end <= start) return;
		output.push(
			`Dialogue: ${ink.layer},${formatTime(start)},${formatTime(end)},Ink,,0,0,0,,{\\an7\\pos(0,0)\\bord0\\shad0\\1c&H${ink.color}&${clip}\\p1}${shape}`,
		);
	};
	const flush = (end: number) => {
		for (const entry of group) {
			const visibleUntil = Math.min(
				end,
				entry.stroke.end ?? end,
				entry.stroke.cuts[0]?.time ?? end,
			);
			emit(entry.stroke, entry.start, visibleUntil, entry.paths.join(" "));
		}
		for (const ink of strokes) {
			if (ink.cuts.length === 0) continue;
			const shape = ink.groups.flat().join(" ");
			const visibleUntil = Math.min(end, ink.end ?? end);
			// A cut only applies to ink that was already on screen when it was made.
			let erased = "";
			for (let i = 0; i < ink.cuts.length; i++) {
				const cut = ink.cuts[i];
				erased += cut.shapes.join(" ") + " ";
				const until = Math.min(visibleUntil, ink.cuts[i + 1]?.time ?? visibleUntil);
				emit(ink, cut.time, until, shape, `\\iclip(${erased.trimEnd()})`);
			}
		}
		group = [];
		strokes.length = 0;
		identifiedStrokes.clear();
		stroke = undefined;
		previous = undefined;
	};
	for (const { time, event, viewport } of events) {
		if (event[0] === 2) {
			flush(toCentiseconds(time));
			continue;
		}
		if (event[0] === 6) {
			const erased = identifiedStrokes.get(event[1]);
			if (erased && erased.end === undefined) erased.end = toCentiseconds(time);
			if (stroke && stroke === erased) {
				stroke = undefined;
				previous = undefined;
			}
			continue;
		}
		if (event[0] === 7) {
			const from = mapTabletInkPoint(
				[1, event[1], event[2], event[5]],
				width,
				height,
				viewport,
			);
			const to = mapTabletInkPoint(
				[1, event[3], event[4], event[5]],
				width,
				height,
				viewport,
			);
			const at = toCentiseconds(time);
			const shape = [segment(from, to), dot(from), dot(to)].filter(Boolean).join(" ");
			for (const ink of strokes) {
				if (
					ink.end !== undefined ||
					ink.right < Math.min(from.x, to.x) - to.r ||
					ink.left > Math.max(from.x, to.x) + to.r ||
					ink.bottom < Math.min(from.y, to.y) - to.r ||
					ink.top > Math.max(from.y, to.y) + to.r
				)
					continue;
				const latest = ink.cuts[ink.cuts.length - 1];
				if (latest?.time === at) latest.shapes.push(shape);
				else ink.cuts.push({ time: at, shapes: [shape] });
			}
			stroke = undefined;
			previous = undefined;
			continue;
		}
		if (event[0] === 0) {
			const [r, g, b] = event[4].toString(16).padStart(6, "0").match(/../g)!;
			stroke = {
				color: b + g + r,
				layer: strokes.length,
				groups: [],
				cuts: [],
				left: Infinity,
				top: Infinity,
				right: -Infinity,
				bottom: -Infinity,
			};
			strokes.push(stroke);
			if (event[5] !== undefined) identifiedStrokes.set(event[5], stroke);
			previous = undefined;
		} else if (!stroke || !previous) continue;
		const point = mapTabletInkPoint(event, width, height, viewport);
		const from = previous;
		const fromTime = previousTime;
		const gap = time - fromTime;
		// Fill short gaps between moving samples without animating across a pen pause.
		if (from && gap <= 65) {
			const frameTime = 1000 / TABLET_INK_RECORDING_FPS;
			for (let offset = frameTime; offset < gap; offset += frameTime) {
				const progress = offset / gap;
				addPoint(
					{
						x: from.x + (point.x - from.x) * progress,
						y: from.y + (point.y - from.y) * progress,
						r: from.r + (point.r - from.r) * progress,
					},
					fromTime + offset,
					stroke,
				);
			}
		}
		addPoint(point, time, stroke);
	}
	flush(finish);
	if (!output.length) return undefined;
	return `[Script Info]\nScriptType: v4.00+\nPlayResX: ${width}\nPlayResY: ${height}\nWrapStyle: 2\nScaledBorderAndShadow: yes\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\nStyle: Ink,Arial,1,&H00000000,&H00000000,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n${output.join("\n")}\n`;
}
