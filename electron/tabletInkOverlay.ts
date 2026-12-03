import path from "node:path";
import { fileURLToPath } from "node:url";
import { BrowserWindow, type Rectangle } from "electron";
import { mapTabletInkPoint, type TabletInkOverlayFrame } from "../src/shared/tabletInk";

const PAGE = `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'">
<title>Recordly Tablet Pen Overlay</title>
<style>html,body{margin:0;overflow:hidden}canvas{display:block;width:100vw;height:100vh}</style>
</head><body><canvas></canvas><script>
const mapPoint = ${mapTabletInkPoint.toString()};
const canvas = document.querySelector('canvas');
const ctx = canvas.getContext('2d');
let viewport;
let previous;
let color;
const marks = [];
let current;

function draw(event) {
  if (event[0] === 0) {
    color = '#' + event[4].toString(16).padStart(6, '0');
    previous = undefined;
  } else if (!previous) return;
  const point = mapPoint(event, canvas.width, canvas.height, viewport);
  ctx.fillStyle = color;
  if (previous) {
    const dx = point.x - previous.x;
    const dy = point.y - previous.y;
    const length = Math.hypot(dx, dy);
    if (length > 0) {
      const nx = -dy / length;
      const ny = dx / length;
      ctx.beginPath();
      ctx.moveTo(previous.x - nx * previous.r, previous.y - ny * previous.r);
      ctx.lineTo(point.x - nx * point.r, point.y - ny * point.r);
      ctx.lineTo(point.x + nx * point.r, point.y + ny * point.r);
      ctx.lineTo(previous.x + nx * previous.r, previous.y + ny * previous.r);
      ctx.closePath();
      ctx.fill();
    }
  }
  ctx.beginPath();
  ctx.arc(point.x, point.y, point.r, 0, 2 * Math.PI);
  ctx.fill();
  previous = point;
}

function eraseArea(event) {
  const from = mapPoint([1, event[1], event[2], event[5]], canvas.width, canvas.height, viewport);
  const to = mapPoint([1, event[3], event[4], event[5]], canvas.width, canvas.height, viewport);
  ctx.save();
  ctx.globalCompositeOperation = 'destination-out';
  ctx.beginPath();
  if (from.x === to.x && from.y === to.y) {
    ctx.arc(to.x, to.y, to.r, 0, 2 * Math.PI);
    ctx.fill();
  } else {
    ctx.lineWidth = to.r * 2;
    ctx.lineCap = 'round';
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(to.x, to.y);
    ctx.stroke();
  }
  ctx.restore();
}

function redraw() {
  const width = Math.round(innerWidth * devicePixelRatio);
  const height = Math.round(innerHeight * devicePixelRatio);
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  ctx.clearRect(0, 0, width, height);
  previous = undefined;
  for (const mark of marks) {
    if (mark.area) eraseArea(mark.area);
    else for (const event of mark.stroke) draw(event);
  }
  if (current !== marks[marks.length - 1]?.stroke) previous = undefined;
}

window.addEventListener('resize', redraw);
window.electronAPI.onTabletInkOverlayFrame(frame => {
  const changed = frame.viewport?.width !== viewport?.width || frame.viewport?.height !== viewport?.height;
  viewport = frame.viewport;
  let dirty = changed;
  for (const event of frame.events) {
    if (event[0] === 2) {
      marks.length = 0;
      current = undefined;
      previous = undefined;
      dirty = true;
      continue;
    }
    if (event[0] === 6) {
      const index = marks.findIndex(mark => mark.stroke?.[0][5] === event[1]);
      if (index >= 0) {
        if (current === marks[index].stroke) current = undefined;
        marks.splice(index, 1);
        dirty = true;
      }
      continue;
    }
    if (event[0] === 7) {
      marks.push({ area: event });
      current = undefined;
      previous = undefined;
      if (!dirty) eraseArea(event);
      continue;
    }
    if (event[0] === 0) {
      current = [];
      marks.push({ stroke: current });
    }
    if (current) {
      current.push(event);
      if (!dirty) draw(event);
    }
  }
  if (dirty) redraw();
});
redraw();
</script></body></html>`;

export async function createTabletInkOverlay(bounds: Rectangle) {
	const window = new BrowserWindow({
		...bounds,
		frame: false,
		roundedCorners: false,
		transparent: true,
		backgroundColor: "#00000000",
		resizable: false,
		movable: false,
		focusable: false,
		skipTaskbar: true,
		hasShadow: false,
		enableLargerThanScreen: true,
		show: false,
		webPreferences: {
			preload: path.join(path.dirname(fileURLToPath(import.meta.url)), "preload.js"),
			nodeIntegration: false,
			contextIsolation: true,
			sandbox: true,
			backgroundThrottling: false,
		},
	});
	window.setIgnoreMouseEvents(true);
	window.setAlwaysOnTop(true, "screen-saver");
	// The saved clip renders the same ink from its tablet timestamps.
	window.setContentProtection(true);
	try {
		await window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(PAGE)}`);
		window.showInactive();
		return window;
	} catch (error) {
		if (!window.isDestroyed()) window.destroy();
		throw error;
	}
}

export function sendTabletInkOverlayFrame(
	window: BrowserWindow | undefined,
	frame: TabletInkOverlayFrame,
) {
	if (window && !window.isDestroyed()) window.webContents.send("tablet-ink-overlay-frame", frame);
}
