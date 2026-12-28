// Pure helpers for discovering local repositories and managing colocated sibling `jj`
// workspaces following Alexandria's convention:
//   jj workspace add --colocate --no-pager <parent>/<repo>-ws-<slug> --name <repo>-ws-<slug>
// Never runs `git worktree add` in a `jj` repository.

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { invalid } from "@earendil-works/pi-roam/v1";

export type LocalRepo = {
	readonly name: string;
	readonly path: string;
	readonly hasJj: boolean;
	readonly hasGit: boolean;
};

export function defaultReposRoot(env: NodeJS.ProcessEnv = process.env): string {
	return env.TASKS_REPOS_ROOT || join(env.HOME || homedir(), "drive");
}

export function discoverRepos(reposRoot: string = defaultReposRoot()): LocalRepo[] {
	if (!existsSync(reposRoot)) return [];
	const repos: LocalRepo[] = [];
	for (const entry of readdirSync(reposRoot, { withFileTypes: true })) {
		if (!entry.isDirectory() || entry.name.startsWith(".") || entry.name.includes("-ws-")) continue;
		const full = join(reposRoot, entry.name);
		const hasJj = existsSync(join(full, ".jj"));
		const hasGit = existsSync(join(full, ".git"));
		if (hasJj || hasGit) {
			repos.push({ name: entry.name, path: full, hasJj, hasGit });
		}
	}
	return repos.sort((a, b) => a.name.localeCompare(b.name));
}

function shortSlug(taskId: string, title: string): string {
	const idPart =
		taskId
			.replace(/[^a-z0-9]/gi, "")
			.slice(-6)
			.toLowerCase() || "task";
	const titlePart = title
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 20);
	return titlePart ? `${titlePart}-${idPart}` : idPart;
}

export interface CreatedJjWorkspace {
	readonly name: string;
	readonly path: string;
}

function pathsMatch(a: string, b: string): boolean {
	try {
		return realpathSync(a) === realpathSync(b);
	} catch {
		return resolve(a) === resolve(b);
	}
}

function errorText(err: unknown): string {
	if (!err || typeof err !== "object") return String(err);
	const e = err as { message?: unknown; stderr?: unknown; stdout?: unknown };
	const parts: string[] = [];
	if (typeof e.message === "string") parts.push(e.message);
	if (typeof e.stderr === "string") parts.push(e.stderr);
	else if (Buffer.isBuffer(e.stderr)) parts.push(e.stderr.toString("utf8"));
	if (typeof e.stdout === "string") parts.push(e.stdout);
	else if (Buffer.isBuffer(e.stdout)) parts.push(e.stdout.toString("utf8"));
	return parts.join("\n");
}

function isNoSuchWorkspaceError(err: unknown): boolean {
	return /no such workspace|doesn't exist/i.test(errorText(err));
}

function isUnsupportedSubcommandError(err: unknown): boolean {
	return /unrecognized subcommand|unknown subcommand|invalid subcommand/i.test(errorText(err));
}

function listJjWorkspaces(resolvedRepo: string): Array<{ name: string; root?: string }> {
	try {
		const out = execFileSync("jj", ["workspace", "list", "--no-pager", "-T", 'name ++ "\\t" ++ root ++ "\\n"'], {
			cwd: resolvedRepo,
			encoding: "utf8",
			timeout: 15_000,
		});
		return out
			.split(/\r?\n/)
			.filter((line) => line.length > 0)
			.map((line) => {
				const tabIdx = line.indexOf("\t");
				if (tabIdx === -1) return { name: line };
				return { name: line.slice(0, tabIdx), root: line.slice(tabIdx + 1) || undefined };
			});
	} catch {
		const out = execFileSync("jj", ["workspace", "list", "--no-pager", "-T", 'name ++ "\\n"'], {
			cwd: resolvedRepo,
			encoding: "utf8",
			timeout: 15_000,
		});
		return out
			.split(/\r?\n/)
			.filter((line) => line.length > 0)
			.map((name) => ({ name }));
	}
}

export function isValidColocatedJjWorkspace(repoPath: string, wsName: string, wsPath: string): boolean {
	const resolvedRepo = resolve(repoPath);
	const resolvedWs = resolve(wsPath);
	try {
		if (!existsSync(resolvedWs) || !statSync(resolvedWs).isDirectory()) return false;
		const wsJjDir = join(resolvedWs, ".jj");
		if (!existsSync(wsJjDir) || !existsSync(join(resolvedWs, ".git"))) return false;
		const repoPointerPath = join(wsJjDir, "repo");
		if (!existsSync(repoPointerPath) || !statSync(repoPointerPath).isFile()) return false;
		const repoTarget = resolve(wsJjDir, readFileSync(repoPointerPath, "utf8").trim());
		if (!pathsMatch(repoTarget, join(resolvedRepo, ".jj", "repo"))) return false;
		const listed = listJjWorkspaces(resolvedRepo).find((ws) => ws.name === wsName);
		if (!listed) return false;
		if (listed.root && !pathsMatch(resolve(resolvedRepo, listed.root), resolvedWs)) return false;
		return true;
	} catch {
		return false;
	}
}

export function createJjWorkspace(repoPath: string, taskId: string, title: string): CreatedJjWorkspace {
	const resolvedRepo = resolve(repoPath);
	if (!existsSync(join(resolvedRepo, ".jj"))) {
		throw invalid("args", `Repository does not have a .jj directory: ${resolvedRepo}`);
	}
	const repoName = basename(resolvedRepo);
	const wsName = `${repoName}-ws-${shortSlug(taskId, title)}`;
	const wsPath = join(dirname(resolvedRepo), wsName);
	if (existsSync(wsPath)) {
		if (isValidColocatedJjWorkspace(resolvedRepo, wsName, wsPath)) {
			return { name: wsName, path: wsPath };
		}
		throw invalid("args", `jj workspace path already exists: ${wsPath}`);
	}
	execFileSync("jj", ["workspace", "add", "--colocate", "--no-pager", wsPath, "--name", wsName], {
		cwd: resolvedRepo,
		encoding: "utf8",
		timeout: 30_000,
	});
	return { name: wsName, path: wsPath };
}

function forgetJjWorkspace(resolvedRepo: string, wsName: string): void {
	try {
		execFileSync("jj", ["workspace", "forget", "--no-pager", wsName], {
			cwd: resolvedRepo,
			encoding: "utf8",
			timeout: 15_000,
		});
	} catch (err) {
		if (!isNoSuchWorkspaceError(err)) throw err;
	}
}

export function cleanupJjWorkspace(repoPath: string, wsName: string, wsPath: string): { removedPath: string | null } {
	const resolvedRepo = resolve(repoPath);
	const resolvedWs = resolve(wsPath);
	const dirExisted = existsSync(resolvedWs);
	if (dirExisted) {
		const statusOut = execFileSync("jj", ["status", "--no-pager"], {
			cwd: resolvedWs,
			encoding: "utf8",
			timeout: 15_000,
		});
		if (!/The working copy has no changes|^No working copy\.$/im.test(statusOut)) {
			throw invalid(
				"args",
				`jj workspace "${wsName}" has uncommitted changes. Commit, squash, or abandon them before cleaning up.`,
			);
		}
	}
	if (existsSync(join(resolvedRepo, ".jj"))) {
		if (dirExisted) {
			try {
				execFileSync("jj", ["workspace", "remove", "--no-pager", wsName], {
					cwd: resolvedRepo,
					encoding: "utf8",
					timeout: 15_000,
				});
			} catch (err) {
				if (isUnsupportedSubcommandError(err)) {
					forgetJjWorkspace(resolvedRepo, wsName);
				} else if (!isNoSuchWorkspaceError(err)) {
					throw err;
				}
			}
		} else {
			// `jj workspace remove` fails when the working-copy directory is already gone on disk.
			forgetJjWorkspace(resolvedRepo, wsName);
		}
	}
	if (existsSync(resolvedWs) && statSync(resolvedWs).isDirectory()) {
		rmSync(resolvedWs, { recursive: true, force: true });
		return { removedPath: resolvedWs };
	}
	return { removedPath: dirExisted ? resolvedWs : null };
}
