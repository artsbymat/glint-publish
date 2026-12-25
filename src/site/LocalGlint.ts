import { spawn, execFile } from "child_process";
import { createHash } from "crypto";
import { existsSync, rmSync, unwatchFile, watchFile } from "fs";
import { copyFile, mkdir, mkdtemp, readdir, rename, rm, writeFile } from "fs/promises";
import { homedir } from "os";
import { dirname, join } from "path";
import { promisify } from "util";
import { requestUrl } from "obsidian";
import { GLINT_RELEASES } from "../constants";
import { assets } from "./Customization";

const TARGETS: Record<string, string> = {
	"linux-x64": "x86_64-unknown-linux-musl.tar.gz",
	"linux-arm64": "aarch64-unknown-linux-musl.tar.gz",
	"darwin-x64": "x86_64-apple-darwin.tar.gz",
	"darwin-arm64": "aarch64-apple-darwin.tar.gz",
	"win32-x64": "x86_64-pc-windows-msvc.zip",
	"win32-arm64": "aarch64-pc-windows-msvc.zip",
};
const PROGRAM = process.platform === "win32" ? "glint.exe" : "glint";

export interface RunningPreview {
	url: string;
	stop(): void;
}

/** Outside the vault, so sync tools never copy the program or the generated pages. */
function cacheFolder(): string {
	const base = process.platform === "win32" ? process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local")
		: process.platform === "darwin" ? join(homedir(), "Library", "Caches")
		: process.env.XDG_CACHE_HOME || join(homedir(), ".cache");
	return join(base, "glint-publish");
}

export function archiveName(version: string, platform: string, arch: string): string {
	// The version comes from the repository and becomes part of an address and a folder name.
	if (!/^v\d+\.\d+\.\d+$/.test(version)) throw new Error("The Glint version of your site is not valid. Check it in Advanced settings.");
	const target = TARGETS[`${platform}-${arch}`];
	if (!target) throw new Error("Glint is not available for this computer.");
	return `glint-${version}-${target}`;
}

export function verifyArchive(name: string, bytes: Uint8Array, checksums: string): void {
	const expected = checksums.split("\n").map(line => line.trim().split(/\s+\*?/)).find(([, file]) => file === name)?.[0];
	if (!expected || createHash("sha256").update(bytes).digest("hex") !== expected.toLowerCase()) {
		throw new Error("The Glint download did not pass its safety check. Nothing was installed. Try again.");
	}
}

function programPath(version: string): string {
	return join(cacheFolder(), version, PROGRAM);
}

export function isInstalled(version: string): boolean {
	archiveName(version, process.platform, process.arch);
	return existsSync(programPath(version));
}

export async function installedVersions(folder = cacheFolder()): Promise<string[]> {
	return existsSync(folder) ? (await readdir(folder)).filter(name => /^v\d+\.\d+\.\d+$/.test(name)) : [];
}

/** Deletes downloaded programs. Pages of a running preview stay in place. */
export async function removePrograms(keep?: string, folder = cacheFolder()): Promise<void> {
	for (const version of await installedVersions(folder)) {
		// Windows keeps a program locked for a moment after it stops.
		if (version !== keep) await rm(join(folder, version), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
	}
}

export async function install(version: string): Promise<void> {
	const name = archiveName(version, process.platform, process.arch);
	const get = async (file: string) => {
		const response = await requestUrl({ url: `${GLINT_RELEASES}/download/${version}/${file}`, throw: false });
		if (response.status !== 200) throw new Error(`Could not download Glint ${version} (status ${response.status}).`);
		return response;
	};
	const [archive, checksums] = await Promise.all([get(name), get("SHA256SUMS")]);
	const bytes = new Uint8Array(archive.arrayBuffer);
	verifyArchive(name, bytes, checksums.text);

	await mkdir(cacheFolder(), { recursive: true });
	const work = await mkdtemp(join(cacheFolder(), "download-"));
	try {
		await writeFile(join(work, name), bytes);
		// Windows includes a tar that reads zip files. Another one on the path may not.
		const tar = process.platform === "win32" ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "tar";
		await promisify(execFile)(tar, ["-xf", name, PROGRAM], { cwd: work });
		await mkdir(dirname(programPath(version)), { recursive: true });
		await rename(join(work, PROGRAM), programPath(version));
	} finally {
		await rm(work, { recursive: true, force: true });
	}
	// An older version can still be running for another vault. The next install tries again.
	await removePrograms(version).catch(() => undefined);
}

export async function startPreview(options: {
	version: string;
	vaultPath: string;
	config: string;
	signal: AbortSignal;
	onExit: () => void;
}): Promise<RunningPreview> {
	const { version, vaultPath, config, signal } = options;
	await mkdir(cacheFolder(), { recursive: true });
	await removeAbandoned();
	const work = await mkdtemp(join(cacheFolder(), `preview-${process.pid}-`));
	const watched: string[] = [];
	const clean = (): void => {
		for (const path of watched) unwatchFile(path);
		try {
			rmSync(work, { recursive: true, force: true, maxRetries: 3 });
		} catch {
			// The next preview removes what is left.
		}
	};

	try {
		await writeFile(join(work, "glint.config.yaml"), config);
		for (const [name, destination] of assets) {
			const source = join(vaultPath, name);
			const target = join(work, destination);
			await mkdir(dirname(target), { recursive: true });
			const sync = (): Promise<void> => (existsSync(source) ? copyFile(source, target) : rm(target, { force: true })).catch(() => undefined);
			await sync();
			// Obsidian does not report changes to CSS and JavaScript files.
			watchFile(source, { interval: 1000 }, () => void sync());
			watched.push(source);
		}
		signal.throwIfAborted();
	} catch (error) {
		clean();
		throw error;
	}

	return new Promise((resolve, reject) => {
		const child = spawn(programPath(version), [
			"build", "--config", join(work, "glint.config.yaml"), "--directory", vaultPath, "--output", join(work, "public"),
			"--no-og", "--serve", "--port", "0", "--wsPort", "0",
		], { cwd: work, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
		let output = "";
		let problem = "";
		let ready = false;
		let stopped = false;
		const stop = (): void => {
			stopped = true;
			child.kill();
			clean();
		};
		signal.addEventListener("abort", stop, { once: true });
		const finish = (error: Error): void => {
			signal.removeEventListener("abort", stop);
			clean();
			if (!ready) reject(stopped ? new DOMException("Preview stopped.", "AbortError") : error);
			else if (!stopped) options.onExit();
		};
		child.once("error", finish);
		child.once("close", () => finish(new Error(problem.trim().split("\n").pop()?.replace(/^(glint )?error: /i, "") || "Glint stopped before the preview was ready.")));
		child.stderr.setEncoding("utf8").on("data", (text: string) => problem = (problem + text).slice(-2000));
		child.stdout.setEncoding("utf8").on("data", (text: string) => {
			if (ready) return;
			output = (output + text).slice(-2000);
			const url = /listening at (http:\/\/localhost:\d+)/.exec(output)?.[1];
			if (!url || stopped) return;
			ready = true;
			resolve({ url, stop });
		});
	});
}

/** Removes pages left behind when Obsidian closed unexpectedly. */
async function removeAbandoned(): Promise<void> {
	for (const name of await readdir(cacheFolder())) {
		const owner = /^preview-(\d+)-/.exec(name)?.[1];
		if (!owner) continue;
		try {
			process.kill(Number(owner), 0);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ESRCH") await rm(join(cacheFolder(), name), { recursive: true, force: true });
		}
	}
}
