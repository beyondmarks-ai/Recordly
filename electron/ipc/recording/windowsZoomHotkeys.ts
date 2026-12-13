import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { getPrebundledNativeHelperPath } from "../paths/binaries";

type ZoomHotkeyInput =
	| {
			kind: "start";
			hold: number;
			timeMs: number;
			cursor: Electron.Point;
			follow: "caret" | "pointer";
	  }
	| { kind: "focus"; hold: number; timeMs: number; cursor: Electron.Point }
	| { kind: "typing"; timeMs: number; cursor: Electron.Point }
	| { kind: "end"; hold: number; timeMs: number };

export function listenForWindowsRecordingZoom(onInput: (event: ZoomHotkeyInput) => void) {
	const executable = getPrebundledNativeHelperPath("recording-zoom-hotkey.exe");
	const helper = spawn(executable, [], { windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
	const messages = createInterface({ input: helper.stdout });
	let active = true;
	helper.stdin.on("error", () => undefined);
	helper.on("error", (error) => {
		if (active) console.warn("Could not start the Windows recording zoom shortcut:", error);
	});
	helper.on("exit", (code) => {
		if (active && code) console.warn(`The Windows recording zoom shortcut exited (${code}).`);
	});
	messages.on("line", (line) => {
		if (!active) return;
		const typing = /^typing (\d{13}) (-?\d{1,10}) (-?\d{1,10})$/.exec(line);
		if (typing) {
			onInput({
				kind: "typing",
				timeMs: Number(typing[1]),
				cursor: { x: Number(typing[2]), y: Number(typing[3]) },
			});
			return;
		}
		const start = /^start (\d{13}) (-?\d{1,10}) (-?\d{1,10})( pointer)?$/.exec(line);
		if (start) {
			const timeMs = Number(start[1]);
			onInput({
				kind: "start",
				hold: timeMs,
				timeMs,
				cursor: { x: Number(start[2]), y: Number(start[3]) },
				follow: start[4] ? "pointer" : "caret",
			});
			return;
		}
		const focus = /^focus (\d{13}) (\d{13}) (-?\d{1,10}) (-?\d{1,10})$/.exec(line);
		if (focus) {
			onInput({
				kind: "focus",
				hold: Number(focus[1]),
				timeMs: Number(focus[2]),
				cursor: { x: Number(focus[3]), y: Number(focus[4]) },
			});
			return;
		}
		const end = /^end (\d{13}) (\d{13})$/.exec(line);
		if (end) onInput({ kind: "end", hold: Number(end[1]), timeMs: Number(end[2]) });
	});

	return () => {
		active = false;
		messages.close();
		helper.stdin.end();
	};
}
