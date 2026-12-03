import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

if (process.platform === "win32") {
	const root = fileURLToPath(new URL("../", import.meta.url));
	const windows = process.env.SystemRoot ?? "C:\\Windows";
	const compiler = ["Framework64", "Framework"]
		.map((runtime) => path.join(windows, "Microsoft.NET", runtime, "v4.0.30319", "csc.exe"))
		.find((candidate) => existsSync(candidate));
	if (!compiler)
		throw new Error(
			"The .NET Framework compiler is required to build recording zoom shortcuts.",
		);

	const native = path.join(root, "electron", "native");
	const wpf = path.join(path.dirname(compiler), "WPF");
	const directory = path.join(native, "bin", `win32-${process.arch}`);
	mkdirSync(directory, { recursive: true });
	execFileSync(
		compiler,
		[
			"/nologo",
			"/optimize+",
			...["UIAutomationClient", "UIAutomationTypes", "WindowsBase"].map(
				(name) => `/reference:${path.join(wpf, `${name}.dll`)}`,
			),
			`/out:${path.join(directory, "recording-zoom-hotkey.exe")}`,
			path.join(native, "RecordingZoomHotkey.cs"),
		],
		{ stdio: "inherit", windowsHide: true },
	);
}
