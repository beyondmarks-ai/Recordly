import { type OcrResultItem, PaddleOCR } from "@paddleocr/paddleocr-js";

export type OcrRequest = (
	| { kind: "initialize"; models: ArrayBuffer[]; mjs: string; wasm: string }
	| { kind: "recognize"; bitmap: ImageBitmap }
) & { id: number };

export type OcrResponse = { id: number; items: OcrResultItem[] } | { id: number; error: string };

let ocr: Awaited<ReturnType<typeof PaddleOCR.create>> | undefined;

self.addEventListener("message", async ({ data }: MessageEvent<OcrRequest>) => {
	const respond = (response: OcrResponse) => self.postMessage(response);
	try {
		if (data.kind === "initialize") {
			const urls = data.models.map((bytes) => URL.createObjectURL(new Blob([bytes])));
			try {
				ocr = await PaddleOCR.create({
					worker: true,
					textDetectionModelName: "PP-OCRv6_small_det",
					textRecognitionModelName: "PP-OCRv6_small_rec",
					textDetectionModelAsset: { url: urls[0] },
					textRecognitionModelAsset: { url: urls[1] },
					ortOptions: {
						backend: "wasm",
						numThreads: 1,
						// ONNX Runtime accepts named URLs as well as a base directory.
						wasmPaths: { mjs: data.mjs, wasm: data.wasm } as unknown as string,
					},
				});
			} finally {
				urls.forEach((url) => URL.revokeObjectURL(url));
			}
			respond({ id: data.id, items: [] });
		} else {
			const bitmap = data.bitmap;
			try {
				if (!ocr) throw new Error("PaddleOCR has not loaded.");
				const [result] = await ocr.predict(bitmap, {
					textDetLimitSideLen: Math.max(bitmap.width, bitmap.height),
				});
				respond({ id: data.id, items: result?.items ?? [] });
			} finally {
				bitmap.close();
			}
		}
	} catch (error) {
		respond({ id: data.id, error: error instanceof Error ? error.message : String(error) });
	}
});
