import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { CaptionCue } from "../../../src/components/video-editor/types";
import type {
	AutoNarrationOptions,
	AutoNarrationProgress,
} from "../../../src/shared/autoHighlights";
import { getFfmpegBinaryPath } from "../ffmpeg/binary";
import type { CaptionAudioCandidate } from "./audioCandidates";
import { extractCaptionAudioSource } from "./generate";

const command = promisify(execFile);
const chunkMs = 24_000;
type Word = NonNullable<CaptionCue["words"]>[number];

async function transcribeSarvamChunk(
	wav: Blob,
	startMs: number,
	endMs: number,
	key: string,
	signal: AbortSignal,
) {
	const form = new FormData();
	form.set("file", wav, "narration.wav");
	form.set("model", "saaras:v4");
	form.set("language_code", "hi-IN");
	form.set("mode", "codemix");
	form.set("timestamp_granularity", "word");
	const response = await fetch("https://api.sarvam.ai/speech-to-text", {
		method: "POST",
		headers: { "api-subscription-key": key },
		body: form,
		signal: AbortSignal.any([signal, AbortSignal.timeout(45_000)]),
	});
	if (!response.ok) throw new Error(`Sarvam narration request failed (HTTP ${response.status}).`);
	const data: { transcript?: unknown; words?: unknown } = await response.json();
	const words: Word[] = [];
	for (const word of Array.isArray(data.words) ? data.words : []) {
		if (
			typeof word?.text !== "string" ||
			!word.text.trim() ||
			typeof word.start !== "number" ||
			typeof word.end !== "number" ||
			!Number.isFinite(word.start) ||
			!Number.isFinite(word.end)
		)
			continue;
		const start = Math.max(startMs, startMs + Math.round(word.start * 1000));
		const end = Math.min(endMs, startMs + Math.round(word.end * 1000));
		if (start < end) words.push({ text: word.text.trim(), startMs: start, endMs: end });
	}
	if (!words.length && typeof data.transcript === "string" && data.transcript.trim())
		throw new Error("Sarvam returned narration without usable word timestamps.");
	return words;
}

function buildCues(words: Word[]) {
	const cues: CaptionCue[] = [];
	for (const word of words.sort((a, b) => a.startMs - b.startMs)) {
		const cue = cues[cues.length - 1];
		if (
			!cue ||
			word.startMs - cue.endMs > 650 ||
			word.endMs - cue.startMs > 7_000 ||
			cue.text.length + word.text.length > 120 ||
			/[.!?।]$/u.test(cue.text)
		) {
			cues.push({
				id: `sarvam-${cues.length + 1}`,
				startMs: word.startMs,
				endMs: word.endMs,
				text: word.text,
				words: [word],
			});
		} else {
			cue.text += /^[,.!?।:;]$/u.test(word.text) ? word.text : ` ${word.text}`;
			cue.endMs = Math.max(cue.endMs, word.endMs);
			cue.words!.push(word);
		}
	}
	return cues;
}

export async function transcribeSarvamNarration(
	input: string,
	candidates: CaptionAudioCandidate[],
	key: string,
	ranges: AutoNarrationOptions["sourceRanges"],
	signal: AbortSignal,
	report: (progress: AutoNarrationProgress) => void,
) {
	const directory = await fs.mkdtemp(path.join(os.tmpdir(), "recordly-sarvam-"));
	try {
		const wavPath = path.join(directory, "narration.wav");
		const chunkPath = path.join(directory, "chunk.wav");
		const ffmpegPath = await getFfmpegBinaryPath();
		await extractCaptionAudioSource({
			videoPath: input,
			ffmpegPath,
			wavPath,
			candidates,
			signal,
		});
		// Caption extraction produces 16 kHz mono PCM.
		const maxMs = Math.ceil(((await fs.stat(wavPath)).size / 32_000) * 1000);
		const spans: NonNullable<AutoNarrationOptions["sourceRanges"]> = [];
		for (const range of [...(ranges ?? [{ startMs: 0, endMs: maxMs }])].sort(
			(a, b) => a.startMs - b.startMs,
		)) {
			const startMs = Math.max(0, range.startMs);
			const endMs = Math.min(maxMs, range.endMs);
			if (endMs <= startMs) continue;
			const previous = spans[spans.length - 1];
			if (previous && previous.endMs >= startMs)
				previous.endMs = Math.max(previous.endMs, endMs);
			else spans.push({ startMs, endMs });
		}
		const total = spans.reduce(
			(sum, span) => sum + Math.ceil((span.endMs - span.startMs) / chunkMs),
			0,
		);
		let completed = 0;
		report({ total, completed });
		const words: Word[] = [];
		for (const span of spans) {
			for (let start = span.startMs; start < span.endMs; start += chunkMs) {
				signal.throwIfAborted();
				const end = Math.min(start + chunkMs, span.endMs);
				const contextStart = Math.max(span.startMs, start - 1000);
				const contextEnd = Math.min(span.endMs, end + 1000);
				await command(
					ffmpegPath,
					[
						"-y",
						"-loglevel",
						"error",
						"-ss",
						String(contextStart / 1000),
						"-i",
						wavPath,
						"-t",
						String((contextEnd - contextStart) / 1000),
						chunkPath,
					],
					{ windowsHide: true, maxBuffer: 64_000, timeout: 30_000, signal },
				);
				const audio = await fs.readFile(chunkPath, { signal });
				const chunk =
					audio.length < 1_680
						? []
						: await transcribeSarvamChunk(
								new Blob([new Uint8Array(audio)], { type: "audio/wav" }),
								contextStart,
								contextEnd,
								key,
								signal,
							);
				for (const word of chunk) {
					const center = (word.startMs + word.endMs) / 2;
					const last = words[words.length - 1];
					if (
						center >= start &&
						center < end &&
						!(last?.text === word.text && last.endMs > word.startMs + 50)
					)
						words.push(word);
				}
				report({ total, completed: ++completed });
			}
		}
		return buildCues(words);
	} finally {
		await fs.rm(directory, { recursive: true, force: true });
	}
}
