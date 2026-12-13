export const AUTO_HIGHLIGHT_BATCH_SIZE = 12;
export const AUTO_HIGHLIGHT_MAX_FRAME_BYTES = 180_000;

export type AutoHighlightKind = "spotlight" | "text-highlight";
export type HighlightBox = { x: number; y: number; width: number; height: number };
export type HighlightKeyframe = HighlightBox & { offsetMs: number };
export type HighlightPalette = "light" | "dark";

export type AutoNarrationOptions = {
	sourceRanges?: { startMs: number; endMs: number }[];
	localOnly?: boolean;
};

export type AutoNarrationProgress = { completed: number; total: number };

export interface AutoHighlightFrame {
	timeMs: number;
	jpeg: string;
	cue: string;
}

interface AutoSuggestionRange {
	startFrame: number;
	anchorFrame: number;
	endFrame: number;
	target: string;
	box: HighlightBox;
	narrationCue?: number;
	spokenPhrase?: string;
	owner?: string;
	markedFrame?: number;
}

export type AutoHighlightSuggestion = AutoSuggestionRange &
	(
		| { kind: AutoHighlightKind }
		| { kind: "typing-zoom"; focusFrames: { frame: number; cx: number; cy: number }[] }
	);

export type AutoHighlightResponse =
	| { success: true; suggestions: AutoHighlightSuggestion[]; skipped?: boolean }
	| { success: false; error: string };
