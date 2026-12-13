export const HIGHLIGHT_DIM = "rgba(0, 0, 0, 0.48)";
export const HIGHLIGHT_GLOW = "rgba(255, 152, 60, 0.8)";
export const HIGHLIGHT_OUTLINE = "#ffdcaa";
export const HIGHLIGHT_MARKER = "rgba(255, 174, 63, 0.28)";
export const HIGHLIGHT_UNDERLINE = "rgba(224, 104, 27, 0.9)";

import type { HighlightPalette } from "@/shared/autoHighlights";

export function getTextHighlightColors(palette?: HighlightPalette) {
	if (palette === "dark")
		return {
			fill: "rgba(111, 86, 36, 0.38)",
			underline: "rgba(255, 210, 126, 0.95)",
		};
	return { fill: HIGHLIGHT_MARKER, underline: HIGHLIGHT_UNDERLINE };
}
