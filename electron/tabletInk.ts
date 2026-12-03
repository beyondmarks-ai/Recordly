import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import path from "node:path";
import { promisify } from "node:util";
import { app, BrowserWindow, type Display, screen } from "electron";
import {
	parseTabletInkEvent,
	type TabletInkEvent,
	type TabletInkStatus,
	type TabletInkViewport,
} from "../src/shared/tabletInk";
import type { SelectedSource } from "./ipc/types";
import { createTabletInkOverlay, sendTabletInkOverlayFrame } from "./tabletInkOverlay";
import { appendTabletInkTimeline, setTabletInkTimelineViewport } from "./tabletInkTimeline";

const USB_PORT = 18767;
const execFileAsync = promisify(execFile);
const ADB_COMMAND_OPTIONS = { windowsHide: true, timeout: 3000 };

let active:
	| {
			displayId: number;
			server: Server;
			overlay?: BrowserWindow;
			history: TabletInkEvent[];
			viewport?: TabletInkViewport;
			client?: Socket;
			clearRequestId?: number;
			usbTimer?: NodeJS.Timeout;
			checkDisplay: () => void;
	  }
	| undefined;
let status: TabletInkStatus = { enabled: false, connected: false };
let lastClearRequestId = 0;

app.on("browser-window-created", (_event, window) => {
	window.once("closed", () => {
		const overlay = active?.overlay;
		if (overlay && BrowserWindow.getAllWindows().every((entry) => entry === overlay)) {
			stopTabletInk();
		}
	});
});

export function getTabletInkStatus(): TabletInkStatus {
	return status;
}

function setStatus(next: TabletInkStatus) {
	if (
		next.enabled === status.enabled &&
		next.connected === status.connected &&
		next.message === status.message
	)
		return;
	status = next;
	for (const window of BrowserWindow.getAllWindows()) {
		if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
			window.webContents.send("tablet-ink-status-changed", status);
		}
	}
}

function findAdb() {
	const pathCandidates = [
		process.env.RECORDLY_ADB_PATH,
		...[process.env.ANDROID_SDK_ROOT, process.env.ANDROID_HOME].flatMap((root) =>
			root ? [path.join(root, "platform-tools", "adb.exe")] : [],
		),
		process.env.LOCALAPPDATA &&
			path.join(process.env.LOCALAPPDATA, "Android", "Sdk", "platform-tools", "adb.exe"),
		process.env.LOCALAPPDATA &&
			path.join(
				process.env.LOCALAPPDATA,
				"Recordly",
				"tablet-tools",
				"platform-tools",
				"adb.exe",
			),
	];
	return pathCandidates.find((candidate) => candidate && existsSync(candidate)) ?? "adb.exe";
}

export function stopTabletInk() {
	const session = active;
	if (!session) return;
	active = undefined;
	clearInterval(session.usbTimer);
	screen.off("display-removed", session.checkDisplay);
	screen.off("display-metrics-changed", session.checkDisplay);
	session.client?.destroy();
	session.server.close();
	if (session.overlay && !session.overlay.isDestroyed()) session.overlay.destroy();
	appendTabletInkTimeline([2]);
	setStatus({ enabled: false, connected: false });
}

export function tabletInkSourceChanged(source: SelectedSource | null) {
	if (
		active &&
		(source?.sourceType !== "screen" || source.display_id !== String(active.displayId))
	) {
		stopTabletInk();
	}
}

export function tabletInkSnapshotForSource(source: SelectedSource | null) {
	if (
		active &&
		source?.sourceType === "screen" &&
		source.display_id === String(active.displayId)
	) {
		return { events: active.history, viewport: active.viewport };
	}
}

export function clearTabletInkForSource(source: SelectedSource | null) {
	const session = active;
	if (!session || !tabletInkSnapshotForSource(source)) return;
	session.history.length = 0;
	sendTabletInkOverlayFrame(session.overlay, { events: [[2]], viewport: session.viewport });
	lastClearRequestId = Math.max(Date.now(), lastClearRequestId + 1);
	session.clearRequestId = lastClearRequestId;
	session.client?.write(`[5,${lastClearRequestId}]\n`);
}

export async function startTabletInk(display: Display) {
	if (active?.displayId === display.id) return;
	stopTabletInk();

	const history: TabletInkEvent[] = [];
	const showInk = (events: readonly TabletInkEvent[]) => {
		sendTabletInkOverlayFrame(session.overlay, { events, viewport: session.viewport });
	};
	const clearInk = (time?: number) => {
		history.length = 0;
		appendTabletInkTimeline([2], time);
	};
	const server = createServer((socket) => {
		if (active !== session || session.client) {
			socket.destroy();
			return;
		}
		session.client = socket;
		socket.setEncoding("utf8");
		socket.setNoDelay(true);
		clearInk();
		showInk([[2]]);
		if (session.clearRequestId) socket.write(`[5,${session.clearRequestId}]\n`);
		if (session.overlay) setStatus({ enabled: true, connected: true });
		let pending = "";
		socket.on("data", (chunk: string) => {
			const receivedAt = performance.now();
			const lines = (pending + chunk).split("\n");
			pending = lines.pop() ?? "";
			if (pending.length > 256) return socket.destroy();
			const updates: TabletInkEvent[] = [];
			for (const line of lines) {
				const message = line.length <= 256 ? parseTabletInkEvent(line) : undefined;
				if (!message) continue;
				if (message[0] === 3) {
					session.viewport = { width: message[1], height: message[2] };
					setTabletInkTimelineViewport(session.viewport);
					continue;
				}
				if (message[0] === 5) {
					if (message[1] === session.clearRequestId) session.clearRequestId = undefined;
					continue;
				}
				if (session.clearRequestId) continue;
				const event = message[0] === 4 ? message[2] : message;
				const time = message[0] === 4 ? receivedAt - message[1] : receivedAt;
				if (event[0] === 2) clearInk(time);
				else {
					history.push(event);
					appendTabletInkTimeline(event, time);
				}
				updates.push(event);
			}
			if (updates.length) showInk(updates);
		});
		socket.on("error", () => socket.destroy());
		socket.on("close", () => {
			if (active !== session || session.client !== socket) return;
			session.client = undefined;
			clearInk();
			showInk([[2]]);
			setStatus({ enabled: true, connected: false });
		});
	});
	const session: NonNullable<typeof active> = {
		displayId: display.id,
		history,
		server,
		checkDisplay: () => {
			const current = screen.getAllDisplays().find((entry) => entry.id === display.id);
			if (!current) stopTabletInk();
			else if (session.overlay && !session.overlay.isDestroyed())
				session.overlay.setBounds(current.bounds);
		},
	};
	active = session;

	try {
		await new Promise<void>((resolve, reject) => {
			server.once("error", reject);
			server.listen(USB_PORT, "127.0.0.1", () => {
				server.removeListener("error", reject);
				resolve();
			});
		});
		server.on("error", () => {
			if (active === session) stopTabletInk();
		});
		if (active !== session) return;
		const overlay = await createTabletInkOverlay(display.bounds);
		if (active !== session) {
			overlay.destroy();
			return;
		}
		session.overlay = overlay;
		showInk([[2], ...history]);
		session.checkDisplay();
		if (active !== session) return;
		screen.on("display-removed", session.checkDisplay);
		screen.on("display-metrics-changed", session.checkDisplay);
		setStatus({ enabled: true, connected: Boolean(session.client) });

		const adb = findAdb();
		const serial = app.commandLine.getSwitchValue("tablet-serial");
		const transport = serial ? ["-s", serial] : ["-d"];
		const endpoint = `tcp:${USB_PORT}`;
		let forwarding = false;
		const ensureForwarding = async () => {
			if (forwarding || active !== session || session.client) return;
			forwarding = true;
			try {
				const { stdout } = await execFileAsync(
					adb,
					[...transport, "reverse", "--list"],
					ADB_COMMAND_OPTIONS,
				);
				if (
					!stdout
						.split("\n")
						.some((line) => line.trim().endsWith(`${endpoint} ${endpoint}`))
				) {
					if (active !== session) return;
					await execFileAsync(
						adb,
						[...transport, "reverse", endpoint, endpoint],
						ADB_COMMAND_OPTIONS,
					);
				}
				if (active === session && !session.client)
					setStatus({ enabled: true, connected: false });
			} catch (error) {
				if (active === session && !session.client) {
					setStatus({
						enabled: true,
						connected: false,
						message:
							(error as NodeJS.ErrnoException).code === "ENOENT"
								? "Install Android platform-tools to use Tablet pen."
								: "Connect the tablet over USB and allow USB debugging.",
					});
				}
			} finally {
				forwarding = false;
			}
		};
		session.usbTimer = setInterval(ensureForwarding, 3000);
		void ensureForwarding();
	} catch (error) {
		if (active === session) stopTabletInk();
		throw error;
	}
}
