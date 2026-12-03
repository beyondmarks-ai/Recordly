import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { getTabletPenFfmpegBinaryPath } from "./ipc/ffmpeg/binary";
import { probeNativeVideoMetadata } from "./ipc/ffmpeg/metadata";
import { renderTabletInkAss, TABLET_INK_RECORDING_FPS } from "./tabletInkTimeline";

const execFileAsync = promisify(execFile);

export async function applyTabletInkVideo(
	videoPath: string,
	events: Parameters<typeof renderTabletInkAss>[0],
) {
	const ffmpeg = await getTabletPenFfmpegBinaryPath();
	const source = await probeNativeVideoMetadata(ffmpeg, videoPath);
	const subtitles = renderTabletInkAss(events, source.width, source.height, source.duration);
	if (!subtitles) return;
	const directory = await mkdtemp(path.join(os.tmpdir(), "recordly-ink-"));
	const subtitlePath = path.join(directory, "ink.ass");
	const staged = path.join(path.dirname(videoPath), `.recordly-ink-${randomUUID()}.mp4`);
	try {
		await writeFile(subtitlePath, subtitles, "utf8");
		await execFileAsync(
			ffmpeg,
			[
				"-hide_banner",
				"-loglevel",
				"error",
				"-i",
				videoPath,
				"-vf",
				`fps=${TABLET_INK_RECORDING_FPS},ass=ink.ass`,
				"-map",
				"0:v:0",
				"-map",
				"0:a?",
				"-c:v",
				"libx264",
				"-preset",
				"veryfast",
				"-crf",
				"15",
				"-pix_fmt",
				"yuv420p",
				"-c:a",
				"copy",
				"-movflags",
				"+faststart",
				staged,
			],
			{ cwd: directory, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
		);
		await rename(staged, videoPath);
	} finally {
		await Promise.allSettled([rm(staged, { force: true }), rm(subtitlePath, { force: true })]);
		await rm(directory, { recursive: true, force: true }).catch(() => undefined);
	}
}
