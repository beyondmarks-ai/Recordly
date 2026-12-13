import type { OcrResultItem } from "@paddleocr/paddleocr-js";
import wasmModule from "onnxruntime-web/ort-wasm-simd-threaded.jsep.mjs?url";
import wasmBinary from "onnxruntime-web/ort-wasm-simd-threaded.jsep.wasm?url";
import type { HighlightBox } from "@/shared/autoHighlights";
import type { OcrRequest, OcrResponse } from "./ocrWorker";

async function createOcr() {
	const models = await window.electronAPI.getHighlightOcrModels();
	if (!models || models.length !== 2) throw new Error("PaddleOCR models are unavailable.");
	// OpenCV generates JavaScript bindings at runtime. Keep it out of the editor document.
	const worker = new Worker(new URL("./ocrWorker.ts", import.meta.url), { type: "module" });
	const pending = new Map<
		number,
		{
			resolve: (items: OcrResultItem[]) => void;
			reject: (error: Error) => void;
		}
	>();
	let nextId = 0;
	const fail = (error: Event) => {
		for (const { reject } of pending.values())
			reject(
				new Error(error instanceof ErrorEvent ? error.message : "PaddleOCR worker failed."),
			);
		pending.clear();
		worker.terminate();
		ocrPromise = undefined;
	};
	worker.addEventListener("error", fail);
	worker.addEventListener("messageerror", fail);
	worker.addEventListener("message", ({ data }: MessageEvent<OcrResponse>) => {
		const request = pending.get(data.id);
		if (!request) return;
		pending.delete(data.id);
		if ("error" in data) request.reject(new Error(data.error));
		else request.resolve(data.items);
	});
	const send = (request: OcrRequest, transfer: Transferable[]) =>
		new Promise<OcrResultItem[]>((resolve, reject) => {
			pending.set(request.id, { resolve, reject });
			try {
				worker.postMessage(request, transfer);
			} catch (error) {
				pending.delete(request.id);
				reject(error);
			}
		});
	try {
		await send(
			{
				id: nextId++,
				kind: "initialize",
				models,
				mjs: new URL(
					import.meta.env.DEV
						? "/__recordly_ocr_ort/ort-wasm-simd-threaded.jsep.mjs"
						: wasmModule,
					location.href,
				).href,
				wasm: new URL(
					import.meta.env.DEV
						? "/__recordly_ocr_ort/ort-wasm-simd-threaded.jsep.wasm"
						: wasmBinary,
					location.href,
				).href,
			},
			models,
		);
	} catch (error) {
		worker.terminate();
		throw error;
	}
	return async (canvas: HTMLCanvasElement) => {
		const bitmap = await createImageBitmap(canvas);
		return send({ id: nextId++, kind: "recognize", bitmap }, [bitmap]);
	};
}

let ocrPromise: ReturnType<typeof createOcr> | undefined;

export async function recognizeHighlightText(canvas: HTMLCanvasElement) {
	ocrPromise ??= createOcr().catch((error) => {
		ocrPromise = undefined;
		throw error;
	});
	return (await ocrPromise)(canvas);
}

function tokens(text: string) {
	return Array.from(text.matchAll(/[\p{L}\p{M}\p{N}\p{Sc}]+/gu), (part) => ({
		value: part[0].normalize("NFKC").toLowerCase(),
		start: part.index,
		end: part.index + part[0].length,
	}));
}

export function findHighlightLabels(
	items: OcrResultItem[],
	label: string,
	{ width, height }: HTMLCanvasElement,
) {
	const phrase = tokens(label)
		.map(({ value }) => value)
		.join(" ");
	if (!phrase) return [];
	return items.flatMap((item) => {
		if (item.score < 0.55 || item.poly.length < 4) return [];
		const text = tokens(item.text)
			.map(({ value }) => value)
			.join(" ");
		if (!` ${text} `.includes(` ${phrase} `)) return [];
		const xs = item.poly.map(([x]) => (x / width) * 100);
		const ys = item.poly.map(([, y]) => (y / height) * 100);
		return [
			{
				x: Math.min(...xs),
				y: Math.min(...ys),
				width: Math.max(...xs) - Math.min(...xs),
				height: Math.max(...ys) - Math.min(...ys),
			},
		];
	});
}

export function findTextHighlightBoxes(
	items: OcrResultItem[],
	phrase: string,
	hint: HighlightBox,
	canvas: HTMLCanvasElement,
	owner?: string,
) {
	const { width, height } = canvas;
	const context = canvas.getContext("2d");
	if (!context) return [];
	const target = tokens(phrase)
		.map(({ value }) => value)
		.join("");
	if (!target) return [];
	const owners = owner ? findHighlightLabels(items, owner, canvas) : [];
	const lines = items
		.flatMap((item) => {
			if (item.score < 0.55 || item.poly.length < 4) return [];
			const x = Math.min(...item.poly.map(([x]) => x));
			const y = Math.min(...item.poly.map(([, y]) => y));
			const right = Math.max(...item.poly.map(([x]) => x));
			const bottom = Math.max(...item.poly.map(([, y]) => y));
			if (right <= x || bottom <= y) return [];
			// Ignore unrelated columns while allowing neighboring lines of a wrapped phrase.
			const nearOwner = owners.some(
				(label) =>
					Math.abs(label.x - (x / width) * 100) <= 12 &&
					(y / height) * 100 >= label.y - 2,
			);
			if (
				!nearOwner &&
				((right / width) * 100 < hint.x - 12 ||
					(x / width) * 100 > hint.x + hint.width + 12 ||
					(bottom / height) * 100 < hint.y - 10 ||
					(y / height) * 100 > hint.y + hint.height + 10)
			)
				return [];
			return [{ x, y, right, bottom, text: item.text }];
		})
		.sort((a, b) => a.y - b.y || a.x - b.x);
	const rows: (typeof lines)[] = [];
	for (const line of lines) {
		const row = rows.find(([first]) => onSameLine(first, line));
		if (row) row.push(line);
		else rows.push([line]);
	}
	const words = rows.flatMap((row) =>
		row
			.sort((a, b) => a.x - b.x)
			.flatMap((line, index) => {
				const words = tokens(line.text);
				const previous = row[index - 1];
				if (
					previous &&
					previous.right > line.x &&
					words.length > 1 &&
					words[0].value.length <= 2 &&
					previous.text.trim().toLowerCase().endsWith(words[0].value)
				)
					words.shift();
				return words.map((word) => ({ ...word, line }));
			}),
	);
	const matches: { boxes: HighlightBox[]; distance: number }[] = [];
	for (let start = 0; start < words.length; start++) {
		let value = "";
		for (let end = start; end < words.length; end++) {
			const word = words[end];
			const previous = words[end - 1];
			if (
				end > start &&
				word.line !== previous.line &&
				(word.line.y - previous.line.bottom >
					(previous.line.bottom - previous.line.y) * 1.5 ||
					Math.abs(word.line.x - previous.line.x) > width * 0.14)
			)
				break;
			value += word.value;
			if (!target.startsWith(value)) break;
			if (value !== target) continue;
			const spans = new Map<typeof word.line, { start: number; end: number }>();
			for (const match of words.slice(start, end + 1))
				spans.set(match.line, {
					start: spans.get(match.line)?.start ?? match.start,
					end: match.end,
				});
			const pieces: { x: number; y: number; right: number; bottom: number }[] = [];
			for (const [line, span] of spans) {
				context.font = `${Math.max(8, line.bottom - line.y)}px system-ui`;
				const full = Math.max(1, context.measureText(line.text).width);
				const offset = (length: number) =>
					context.measureText(line.text.slice(0, length)).width / full;
				const x = Math.max(0, line.x + offset(span.start) * (line.right - line.x) - 2);
				const right = Math.min(
					width,
					line.x + offset(span.end) * (line.right - line.x) + 2,
				);
				const piece = { x, right, y: line.y, bottom: line.bottom };
				const previous = pieces[pieces.length - 1];
				if (
					previous &&
					onSameLine(previous, piece) &&
					piece.x - previous.right <= piece.bottom - piece.y
				) {
					previous.y = Math.min(previous.y, piece.y);
					previous.right = Math.max(previous.right, piece.right);
					previous.bottom = Math.max(previous.bottom, piece.bottom);
				} else pieces.push(piece);
			}
			const boxes = pieces.map((piece) => ({
				x: (piece.x / width) * 100,
				y: (piece.y / height) * 100,
				width: ((piece.right - piece.x) / width) * 100,
				height: ((piece.bottom - piece.y) / height) * 100,
			}));
			const box = boxes[0];
			let distance = Math.hypot(box.x - hint.x, box.y - hint.y);
			if (owners.length) {
				const ownerDistance = Math.min(
					...owners.map((label) =>
						box.y + box.height < label.y - 2
							? Infinity
							: Math.abs(box.x - label.x) * 2.5 + Math.abs(box.y - label.y) * 0.25,
					),
				);
				if (ownerDistance > 35) continue;
				distance = ownerDistance + distance * 0.45;
			}
			if (
				!matches.some(
					(item) => Math.hypot(item.boxes[0].x - box.x, item.boxes[0].y - box.y) < 0.5,
				)
			)
				matches.push({ boxes, distance });
			break;
		}
	}
	matches.sort((a, b) => a.distance - b.distance);
	if (matches.length > 1 && matches[1].distance - matches[0].distance < 2.5) return [];
	return matches[0]?.boxes ?? [];
}

function onSameLine(a: { y: number; bottom: number }, b: { y: number; bottom: number }) {
	const overlap = Math.min(a.bottom, b.bottom) - Math.max(a.y, b.y);
	return overlap > 0.6 * Math.min(a.bottom - a.y, b.bottom - b.y);
}
