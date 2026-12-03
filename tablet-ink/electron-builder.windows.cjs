const fs = require("node:fs");
const path = require("node:path");
const JSON5 = require("json5");

const root = path.join(__dirname, "..");
const base = JSON5.parse(fs.readFileSync(path.join(root, "electron-builder.json5"), "utf8"));
const { version } = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const apk = "tablet-ink/android/Recordly Tablet Pen.apk";
if (!fs.existsSync(path.join(root, apk))) {
	throw new Error(
		"Build the signed Recordly Tablet Pen APK before creating the Windows installer.",
	);
}

module.exports = {
	...base,
	extraMetadata: {
		...base.extraMetadata,
		version: `${version}${version.includes("-") ? "." : "-"}tablet.3`,
	},
	// Match upstream's desktop install identity and keep official builds off this update path.
	publish: null,
	directories: { ...base.directories, output: "release-tablet" },
	win: {
		...base.win,
		target: [{ target: "nsis", arch: ["x64"] }],
		artifactName: "Recordly-Tablet-Setup-${version}-${arch}.${ext}",
		extraResources: [
			{
				from: "tablet-ink",
				to: "tablet-ink",
				filter: ["Setup-TabletPen.ps1", "Watch-TabletUsb.ps1"],
			},
			{ from: apk, to: "tablet-ink/Recordly Tablet Pen.apk" },
		],
	},
	nsis: {
		...base.nsis,
		include: "tablet-ink/windows-installer.nsh",
		deleteAppDataOnUninstall: false,
	},
};
