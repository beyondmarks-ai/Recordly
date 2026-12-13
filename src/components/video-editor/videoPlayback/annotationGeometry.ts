import type { AnnotationRegion } from "../types";

/** Tracked boxes use the source frame's presentation time in the annotation's timeline. */
export function getAnnotationGeometry<
	T extends Pick<AnnotationRegion, "startMs" | "position" | "size" | "highlightPath">,
>(annotation: T, timeMs: number): T {
	const path = annotation.highlightPath;
	if (!path?.length) return annotation;
	const time = timeMs - annotation.startMs;
	let low = 0;
	let high = path.length - 1;
	while (low < high) {
		const at = Math.ceil((low + high) / 2);
		if (path[at].offsetMs <= time) low = at;
		else high = at - 1;
	}
	const { x, y, width, height } = path[low];
	return { ...annotation, position: { x, y }, size: { width, height } };
}
