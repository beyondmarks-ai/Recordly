import { useEffect, useRef, useState } from "react";
import { useScopedT } from "@/contexts/I18nContext";
import type { AnnotationSelection } from "../annotationPlacement";

interface Point {
	x: number;
	y: number;
}

function selectionBetween(start: Point, end: Point): AnnotationSelection {
	return {
		x: Math.min(start.x, end.x),
		y: Math.min(start.y, end.y),
		width: Math.abs(start.x - end.x),
		height: Math.abs(start.y - end.y),
	};
}

export function HighlightSelection({
	onComplete,
	onCancel,
}: {
	onComplete: (selection?: AnnotationSelection) => void;
	onCancel: () => void;
}) {
	const t = useScopedT("editing");
	const surface = useRef<HTMLButtonElement>(null);
	const start = useRef<(Point & { pointerId: number }) | null>(null);
	const [draft, setDraft] = useState<AnnotationSelection | null>(null);

	useEffect(() => surface.current?.focus(), []);

	const instruction = t("drawHighlight", "Drag over the area to highlight");
	const keyboardHint = t(
		"drawHighlightKeyboard",
		"Press Enter to place a centered highlight or Escape to cancel.",
	);

	return (
		<button
			ref={surface}
			type="button"
			data-highlight-selection
			aria-label={`${instruction}. ${keyboardHint}`}
			className="absolute inset-0 z-[1100] touch-none cursor-crosshair select-none overflow-hidden bg-transparent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-white"
			onClick={(event) => {
				if (event.detail === 0) onComplete();
			}}
			onKeyDown={(event) => {
				if (event.key !== "Escape") return;
				event.preventDefault();
				event.stopPropagation();
				onCancel();
			}}
			onPointerDown={(event) => {
				if (event.button !== 0 || start.current) return;
				start.current = { x: event.clientX, y: event.clientY, pointerId: event.pointerId };
				event.currentTarget.setPointerCapture(event.pointerId);
			}}
			onPointerMove={(event) => {
				if (start.current?.pointerId !== event.pointerId) return;
				setDraft(selectionBetween(start.current, { x: event.clientX, y: event.clientY }));
			}}
			onPointerUp={(event) => {
				if (start.current?.pointerId !== event.pointerId) return;
				const selection = selectionBetween(start.current, {
					x: event.clientX,
					y: event.clientY,
				});
				start.current = null;
				setDraft(null);
				if (selection.width >= 3 && selection.height >= 3) onComplete(selection);
			}}
			onLostPointerCapture={() => {
				start.current = null;
				setDraft(null);
			}}
		>
			<span className="pointer-events-none absolute left-1/2 top-2 -translate-x-1/2 rounded-md bg-black/80 px-2.5 py-1 text-xs text-white">
				{instruction}
			</span>
			{draft && (
				<span
					className="pointer-events-none absolute border border-amber-300 bg-amber-300/20"
					style={{
						left: draft.x - (surface.current?.getBoundingClientRect().left ?? 0),
						top: draft.y - (surface.current?.getBoundingClientRect().top ?? 0),
						width: draft.width,
						height: draft.height,
					}}
				/>
			)}
		</button>
	);
}
