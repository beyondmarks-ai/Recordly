import {
	getTextHighlightColors,
	HIGHLIGHT_DIM,
	HIGHLIGHT_GLOW,
	HIGHLIGHT_OUTLINE,
} from "@/components/video-editor/annotationHighlightStyle";
import {
	type AnnotationRegion,
	BASE_PREVIEW_WIDTH,
	BLUR_ANNOTATION_STRENGTH,
} from "@/components/video-editor/types";
import { getAnnotationGeometry } from "@/components/video-editor/videoPlayback/annotationGeometry";
import { isAnnotationActiveAtTime } from "@/components/video-editor/videoPlayback/annotationVisibility";
import { getAnnotationTextLayout, renderArrow, renderText } from "./annotationDrawing";

export interface AnnotationRenderAssets {
	imageCache: Map<string, HTMLImageElement>;
}

interface AnnotationSceneTransform {
	scale: number;
	x: number;
	y: number;
}

interface AnnotationCoordinateRect {
	x: number;
	y: number;
	width: number;
	height: number;
}

function transformAnnotationRect(
	rect: { x: number; y: number; width: number; height: number },
	sceneTransform?: AnnotationSceneTransform,
) {
	if (!sceneTransform) {
		return rect;
	}

	return {
		x: rect.x * sceneTransform.scale + sceneTransform.x,
		y: rect.y * sceneTransform.scale + sceneTransform.y,
		width: rect.width * sceneTransform.scale,
		height: rect.height * sceneTransform.scale,
	};
}

const annotationImagePromiseCache = new Map<string, Promise<HTMLImageElement | null>>();

function renderTextHighlight(
	ctx: CanvasRenderingContext2D,
	{ x, y, width, height }: AnnotationCoordinateRect,
	scale: number,
	palette: AnnotationRegion["highlightPalette"],
) {
	const colors = getTextHighlightColors(palette);
	ctx.save();
	ctx.beginPath();
	ctx.roundRect(x, y, width, height, 2 * scale);
	ctx.clip();
	ctx.fillStyle = colors.fill;
	ctx.fillRect(x, y, width, height);
	ctx.fillStyle = colors.underline;
	const underline = Math.min(height, 2 * scale);
	ctx.fillRect(x, y + height - underline, width, underline);
	ctx.restore();
}

function renderSpotlight(
	ctx: CanvasRenderingContext2D,
	{ x, y, width, height }: AnnotationCoordinateRect,
	canvasWidth: number,
	canvasHeight: number,
	scale: number,
) {
	const radius = Math.min(12 * scale, width / 2, height / 2);
	const stroke = Math.min(2 * scale, width / 2, height / 2);
	ctx.save();
	// Keep the entire hole inside the outer path even when the camera crops the target.
	ctx.beginPath();
	ctx.rect(
		Math.min(0, x),
		Math.min(0, y),
		Math.max(canvasWidth, x + width) - Math.min(0, x),
		Math.max(canvasHeight, y + height) - Math.min(0, y),
	);
	ctx.roundRect(x, y, width, height, radius);
	ctx.fillStyle = HIGHLIGHT_DIM;
	ctx.fill("evenodd");
	ctx.beginPath();
	ctx.roundRect(
		x + stroke / 2,
		y + stroke / 2,
		width - stroke,
		height - stroke,
		Math.max(0, radius - stroke / 2),
	);
	ctx.strokeStyle = HIGHLIGHT_OUTLINE;
	ctx.lineWidth = stroke;
	ctx.shadowColor = HIGHLIGHT_GLOW;
	ctx.shadowBlur = 12 * scale;
	ctx.stroke();
	ctx.restore();
}

let blurBufferCanvas: HTMLCanvasElement | null = null;

function getBlurBufferCanvas(): HTMLCanvasElement | null {
	if (typeof document === "undefined") return null;
	if (!blurBufferCanvas) {
		blurBufferCanvas = document.createElement("canvas");
	}
	return blurBufferCanvas;
}

function getAnnotationImageContent(annotation: AnnotationRegion): string | null {
	const source = annotation.imageContent || annotation.content;
	if (!source || !source.startsWith("data:image")) {
		return null;
	}

	return source;
}

function loadAnnotationImage(source: string): Promise<HTMLImageElement | null> {
	const cachedPromise = annotationImagePromiseCache.get(source);
	if (cachedPromise) {
		return cachedPromise;
	}

	const loadPromise = new Promise<HTMLImageElement | null>((resolve) => {
		const img = new Image();
		img.onload = () => resolve(img);
		img.onerror = () => {
			console.error("[AnnotationRenderer] Failed to load image annotation");
			resolve(null);
		};
		img.src = source;
	});

	annotationImagePromiseCache.set(source, loadPromise);
	return loadPromise;
}

export async function preloadAnnotationAssets(
	annotations: AnnotationRegion[] = [],
): Promise<AnnotationRenderAssets> {
	const uniqueSources = [
		...new Set(
			annotations
				.filter((annotation) => annotation.type === "image")
				.map((annotation) => getAnnotationImageContent(annotation))
				.filter((source): source is string => !!source),
		),
	];

	if (uniqueSources.length === 0) {
		return { imageCache: new Map() };
	}

	const loadedSources = await Promise.all(
		uniqueSources.map(async (source) => {
			const image = await loadAnnotationImage(source);
			return image ? ([source, image] as const) : null;
		}),
	);

	return {
		imageCache: new Map(
			loadedSources.filter((entry): entry is readonly [string, HTMLImageElement] => !!entry),
		),
	};
}

async function renderImage(
	ctx: CanvasRenderingContext2D,
	annotation: AnnotationRegion,
	x: number,
	y: number,
	width: number,
	height: number,
	assets?: AnnotationRenderAssets,
): Promise<void> {
	const source = getAnnotationImageContent(annotation);
	if (!source) {
		return;
	}

	const img = assets?.imageCache.get(source) ?? (await loadAnnotationImage(source));
	if (!img) {
		return;
	}

	const imgAspect = img.width / img.height;
	const boxAspect = width / height;

	let drawWidth = width;
	let drawHeight = height;
	let drawX = x;
	let drawY = y;

	if (imgAspect > boxAspect) {
		drawHeight = width / imgAspect;
		drawY = y + (height - drawHeight) / 2;
	} else {
		drawWidth = height * imgAspect;
		drawX = x + (width - drawWidth) / 2;
	}

	ctx.drawImage(img, drawX, drawY, drawWidth, drawHeight);
}

export async function renderAnnotations(
	ctx: CanvasRenderingContext2D,
	annotations: AnnotationRegion[],
	canvasWidth: number,
	canvasHeight: number,
	currentTimeMs: number,
	scaleFactor: number = 1.0,
	assets?: AnnotationRenderAssets,
	sceneTransform?: AnnotationSceneTransform,
	coordinateRect?: AnnotationCoordinateRect,
): Promise<void> {
	const activeAnnotations = annotations.filter((ann) =>
		isAnnotationActiveAtTime(ann, currentTimeMs),
	);

	const sortedAnnotations = [...activeAnnotations].sort((a, b) => a.zIndex - b.zIndex);
	const annotationRect = coordinateRect ?? {
		x: 0,
		y: 0,
		width: canvasWidth,
		height: canvasHeight,
	};

	for (const region of sortedAnnotations) {
		const annotation = getAnnotationGeometry(region, currentTimeMs);
		const rect = transformAnnotationRect(
			{
				x: annotationRect.x + (annotation.position.x / 100) * annotationRect.width,
				y: annotationRect.y + (annotation.position.y / 100) * annotationRect.height,
				width: (annotation.size.width / 100) * annotationRect.width,
				height: (annotation.size.height / 100) * annotationRect.height,
			},
			sceneTransform,
		);
		const { x, y, width, height } = rect;
		const effectiveScaleFactor = scaleFactor * (sceneTransform?.scale ?? 1);

		switch (annotation.type) {
			case "spotlight":
				renderSpotlight(ctx, rect, canvasWidth, canvasHeight, effectiveScaleFactor);
				break;

			case "text-highlight":
				renderTextHighlight(ctx, rect, effectiveScaleFactor, annotation.highlightPalette);
				break;

			case "text":
				renderText(ctx, annotation, x, y, width, height, effectiveScaleFactor);
				break;

			case "image":
				await renderImage(ctx, annotation, x, y, width, height, assets);
				break;

			case "figure":
				if (annotation.figureData) {
					renderArrow(
						ctx,
						annotation.figureData.arrowDirection,
						annotation.figureData.color,
						annotation.figureData.strokeWidth,
						x,
						y,
						width,
						height,
						effectiveScaleFactor,
					);
				}
				break;

			case "blur": {
				// Match source-space and preview radii against the recorded content,
				// rather than including wallpaper padding in the export scale.
				const blurScale = coordinateRect
					? (coordinateRect.width / BASE_PREVIEW_WIDTH) * (sceneTransform?.scale ?? 1)
					: effectiveScaleFactor;
				const blurStrength =
					(annotation.blurIntensity ?? BLUR_ANNOTATION_STRENGTH) * blurScale;
				const padding = Math.ceil(blurStrength * 2);

				ctx.save();

				ctx.beginPath();
				ctx.rect(x, y, width, height);
				ctx.clip();

				// Cover the padded region with whole source pixels. During zooms its
				// intersection with an edge can be less than one pixel; assigning that
				// fractional size to a canvas would truncate it to zero.
				const sx = Math.max(0, Math.floor(x - padding));
				const sy = Math.max(0, Math.floor(y - padding));
				const right = Math.min(Math.floor(canvasWidth), Math.ceil(x + width + padding));
				const bottom = Math.min(Math.floor(canvasHeight), Math.ceil(y + height + padding));
				const sw = right - sx;
				const sh = bottom - sy;

				if (Number.isFinite(sw) && Number.isFinite(sh) && sw > 0 && sh > 0) {
					const buffer = getBlurBufferCanvas();
					if (buffer) {
						buffer.width = sw;
						buffer.height = sh;
						const bCtx = buffer.getContext("2d");
						if (bCtx) {
							bCtx.drawImage(ctx.canvas, sx, sy, sw, sh, 0, 0, sw, sh);

							ctx.filter = `blur(${blurStrength}px)`;
							ctx.drawImage(buffer, sx, sy);

							if (annotation.blurColor && annotation.blurColor !== "transparent") {
								ctx.filter = "none";
								ctx.fillStyle = annotation.blurColor;
								ctx.fillRect(x, y, width, height);
							}
						}
					}
				}

				ctx.restore();
				break;
			}
		}
	}
}

export async function renderAnnotationToCanvas(
	annotation: AnnotationRegion,
	width: number,
	height: number,
	scaleFactor: number = 1.0,
	assets?: AnnotationRenderAssets,
): Promise<HTMLCanvasElement | null> {
	const canvasWidth = Math.max(1, Math.ceil(width));
	const canvasHeight = Math.max(1, Math.ceil(height));
	const canvas = document.createElement("canvas");
	canvas.width = canvasWidth;
	canvas.height = canvasHeight;

	const ctx = canvas.getContext("2d");
	if (!ctx) {
		return null;
	}

	if (annotation.type === "text") {
		canvas.height = Math.ceil(
			getAnnotationTextLayout(ctx, annotation, canvasWidth, canvasHeight, scaleFactor).height,
		);
	}
	ctx.imageSmoothingEnabled = true;
	ctx.imageSmoothingQuality = "high";

	switch (annotation.type) {
		case "text-highlight":
			renderTextHighlight(
				ctx,
				{ x: 0, y: 0, width, height },
				scaleFactor,
				annotation.highlightPalette,
			);
			break;

		case "text":
			renderText(ctx, annotation, 0, 0, canvasWidth, canvasHeight, scaleFactor);
			break;

		case "image":
			await renderImage(ctx, annotation, 0, 0, canvasWidth, canvasHeight, assets);
			break;

		case "figure":
			if (!annotation.figureData) {
				return null;
			}

			renderArrow(
				ctx,
				annotation.figureData.arrowDirection,
				annotation.figureData.color,
				annotation.figureData.strokeWidth,
				0,
				0,
				canvasWidth,
				canvasHeight,
				scaleFactor,
			);
			break;
		case "blur":
		case "spotlight":
			// These effects need the full composited frame.
			return null;
	}

	return canvas;
}
