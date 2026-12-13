import type { AnnotationRegion, CaptionCue } from "../types";
import type { Sample } from "./frames";

export function narrationForSample(
	sample: Sample,
	captions: CaptionCue[],
	masks: AnnotationRegion[],
	exposedCues: Map<number, CaptionCue>,
) {
	if (masks.some((mask) => mask.startMs < sample.endMs && mask.endMs > sample.startMs)) return "";
	return captions
		.map((cue, index) => ({ cue, id: index + 1 }))
		.filter(
			({ cue }) =>
				cue.text.trim() &&
				cue.startMs < sample.endMs &&
				cue.endMs > sample.startMs &&
				!masks.some((mask) => mask.startMs < cue.endMs && mask.endMs > cue.startMs),
		)
		.slice(0, 2)
		.map(({ cue, id }) => {
			const text = cue.words
				? cue.words
						.map(({ text }) => text.trim())
						.filter(Boolean)
						.join(" ")
						.replace(/\s+([,.!?।])/gu, "$1")
				: cue.text.trim();
			if (!text) return "";
			exposedCues.set(id, cue);
			return `Narration cue ${id} (${Math.round(cue.startMs)}–${Math.round(cue.endMs)}ms): ${text.slice(0, 125)}`;
		})
		.filter(Boolean)
		.join(" | ");
}

export function spokenPhraseSpan(cue: CaptionCue, phrase?: string) {
	const tokens = (text: string) =>
		text
			.normalize("NFKC")
			.toLowerCase()
			.match(/[\p{L}\p{M}\p{N}\p{Sc}]+/gu) ?? [];
	const target = tokens(phrase ?? "").join(" ");
	if (!target || !cue.words?.length) return undefined;
	const words = cue.words.flatMap((word) => tokens(word.text).map((text) => ({ text, word })));
	const count = target.split(" ").length;
	const matches = words.flatMap(({ word }, index) =>
		words
			.slice(index, index + count)
			.map(({ text }) => text)
			.join(" ") === target
			? [{ startMs: word.startMs, endMs: words[index + count - 1].word.endMs }]
			: [],
	);
	return matches.length === 1 ? matches[0] : undefined;
}

export function limitHighlightToNarration(sample: Sample, cue: CaptionCue, phrase?: string) {
	// Let the callout settle just before the spoken phrase and leave time to read it.
	const spoken = spokenPhraseSpan(cue, phrase) ?? cue;
	const startMs = Math.max(sample.startMs, spoken.startMs - 180);
	const endMs = Math.min(sample.endMs, Math.max(spoken.endMs + 350, spoken.startMs + 550));
	return endMs > startMs ? { ...sample, startMs, endMs } : null;
}
