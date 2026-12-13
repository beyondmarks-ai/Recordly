import { ProgressBar } from "@heroui/react";
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { MagicWand } from "@/components/ui/icons";
import { toast } from "@/components/ui/toast";
import { useScopedT } from "@/contexts/I18nContext";
import type { AutoNarrationProgress } from "@/shared/autoHighlights";
import type { AutoHighlightProgress, generateAutoHighlights } from "../autoHighlights/generate";
import { projectCaptionCues } from "../captionTimeline";
import { getClipSourceEndMs, getClipSourceStartMs } from "../types";

const phases = { scan: 0, capture: 0, analyze: 1, verify: 2 } as const;
type Progress =
	| AutoHighlightProgress
	| { phase: "prepare" | "cancel" }
	| ({ phase: "narration" } & Partial<AutoNarrationProgress>);

type Source = Omit<
	Parameters<typeof generateAutoHighlights>[0],
	"signal" | "onProgress" | "sourceDurationMs" | "path"
> & {
	path: string | null;
	sourcePath: string | null;
};

export function AutoHighlightButton({
	source,
	disabled,
	getDuration,
	apply,
}: {
	source: Source;
	disabled: boolean;
	getDuration: () => number;
	apply: (result: Awaited<ReturnType<typeof generateAutoHighlights>>) => void;
}) {
	const t = useScopedT("editing");
	const stageId = useId();
	const active = useRef<AbortController | null>(null);
	const [progress, setProgress] = useState<Progress | null>(null);
	const [startedAt, setStartedAt] = useState<number | null>(null);
	const [seconds, setSeconds] = useState(0);
	useEffect(() => {
		if (startedAt === null) return;
		const timer = window.setInterval(() => {
			setSeconds(Math.floor((performance.now() - startedAt) / 1000));
		}, 1000);
		return () => window.clearInterval(timer);
	}, [startedAt]);
	const { path, sourcePath, crop, clips, annotations } = source;
	// biome-ignore lint/correctness/useExhaustiveDependencies: Changing the source invalidates in-flight analysis.
	useEffect(
		() => () => {
			if (!active.current) return;
			active.current.abort();
			window.electronAPI?.cancelAutoHighlightAnalysis?.();
		},
		[path, sourcePath, crop, clips, annotations],
	);

	const label = t("autoHighlight", "Auto");
	const explanation = t(
		"autoHighlightCloud",
		"Auto sends sampled frames and narration text to Gemini. When configured, Sarvam receives narration audio from recordings without blur masks.",
	);
	const cancel = t("autoHighlightCancel", "Cancel Auto");

	const run = async () => {
		if (active.current) {
			setProgress({ phase: "cancel" });
			active.current.abort();
			window.electronAPI?.cancelAutoHighlightAnalysis?.();
			return;
		}
		if (!path) return;
		const controller = new AbortController();
		active.current = controller;
		setSeconds(0);
		setStartedAt(performance.now());
		setProgress({ phase: "prepare" });
		try {
			const { generateAutoHighlights } = await import("../autoHighlights/generate");
			controller.signal.throwIfAborted();
			let captions = source.captions;
			if (!captions.length && sourcePath && window.electronAPI.prepareAutoNarration) {
				setProgress({ phase: "narration" });
				const unsubscribe = window.electronAPI.onAutoNarrationProgress?.((update) => {
					if (!controller.signal.aborted) setProgress({ phase: "narration", ...update });
				});
				const narration = await window.electronAPI
					.prepareAutoNarration(sourcePath, {
						localOnly: annotations.some(({ type }) => type === "blur"),
						sourceRanges: clips.length
							? clips.map((clip) => ({
									startMs: getClipSourceStartMs(clip),
									endMs: getClipSourceEndMs(clip),
								}))
							: undefined,
					})
					.finally(() => unsubscribe?.());
				controller.signal.throwIfAborted();
				if (!narration.success) throw new Error(narration.error);
				captions = clips.length
					? projectCaptionCues(narration.cues, clips)
					: narration.cues;
			}
			const result = await generateAutoHighlights({
				...source,
				captions,
				path,
				sourceDurationMs: getDuration(),
				signal: controller.signal,
				onProgress: (update) => {
					if (!controller.signal.aborted) setProgress(update);
				},
			});
			controller.signal.throwIfAborted();
			const { highlights, zooms, ocrUnavailable, skipped } = result;
			if (highlights.length || zooms.length) {
				apply(result);
				toast.success(t("autoHighlightDone", "Automatic edits added."));
			} else if (!ocrUnavailable && !skipped) {
				toast.info(t("autoHighlightEmpty", "No matching highlights or zooms were found."));
			}
			if (ocrUnavailable)
				toast.error(
					t("autoHighlightOcrFailed", "PaddleOCR could not verify text highlights."),
				);
			if (skipped)
				toast.info(
					t("autoHighlightSkipped", "Gemini could not analyze some recording sections."),
				);
		} catch (error) {
			if (!controller.signal.aborted)
				toast.error(t("autoHighlightFailed", "Auto analysis failed."), {
					description: error instanceof Error ? error.message : String(error),
				});
		} finally {
			active.current = null;
			setProgress(null);
			setStartedAt(null);
		}
	};

	const scan = progress?.phase === "scan" ? progress : null;
	const batch = progress && "batch" in progress && progress.phase !== "scan" ? progress : null;
	const narration = progress?.phase === "narration" ? progress : null;
	let value: number | undefined;
	if (narration?.total) value = (15 * (narration.completed ?? 0)) / narration.total;
	else if (scan) value = 15 + 20 * (scan.total ? scan.completed / scan.total : 1);
	else if (batch)
		value =
			35 +
			(65 *
				(batch.batch * 3 +
					phases[batch.phase] +
					(batch.total ? batch.completed / batch.total : 1))) /
				(batch.batches * 3);
	const descriptions = {
		prepare: t("autoHighlightPreparing", "Opening the recording"),
		narration: t("autoHighlightNarration", "Transcribing narration"),
		scan: t("autoHighlightScanning", "Scanning recording for screen changes"),
		capture: t("autoHighlightReadingFrames", "Reading frames"),
		analyze: t("autoHighlightWaitingForGemini", "Waiting for Gemini"),
		verify: t("autoHighlightVerifying", "Tracking highlights frame by frame"),
		cancel: t("autoHighlightStopping", "Stopping analysis"),
	};
	const stage = narration?.total
		? `${descriptions.narration} ${narration.completed ?? 0}/${narration.total}`
		: progress
			? descriptions[progress.phase]
			: "";
	const clock = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

	return (
		<>
			<Button
				variant="ghost"
				size="sm"
				className="h-7 shrink-0 gap-1.5 px-2 text-xs"
				disabled={
					progress
						? progress.phase === "cancel"
						: disabled || !window.electronAPI?.analyzeAutoHighlights
				}
				aria-label={progress ? cancel : label}
				title={progress ? cancel : explanation}
				onClick={() => void run()}
			>
				<MagicWand className="size-3.5" aria-hidden="true" />
				<span>{batch ? `${label} ${batch.batch + 1}/${batch.batches}` : label}</span>
			</Button>
			{progress && (
				<div className="mx-auto min-w-0 basis-full px-4">
					<div className="mx-auto max-w-80 space-y-1.5 rounded-md border border-foreground/10 bg-surface px-3 py-2">
						<div className="flex items-center gap-1.5 text-xs">
							<span
								aria-hidden="true"
								className="size-3 shrink-0 rounded-full border-2 border-foreground/15 border-t-foreground/75 motion-safe:animate-spin"
							/>
							<span id={stageId} role="status">
								{stage}
							</span>
							<span
								aria-hidden="true"
								className="ml-auto shrink-0 text-muted-foreground tabular-nums"
							>
								{clock}
							</span>
						</div>
						<ProgressBar
							aria-label={label}
							aria-describedby={stageId}
							value={value}
							isIndeterminate={value === undefined}
						>
							<ProgressBar.Track className="h-1 rounded-full">
								<ProgressBar.Fill className="rounded-full" />
							</ProgressBar.Track>
						</ProgressBar>
					</div>
				</div>
			)}
		</>
	);
}
