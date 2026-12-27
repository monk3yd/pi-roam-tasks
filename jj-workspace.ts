// Pure helpers for discovering local repositories and managing colocated sibling `jj`
// workspaces following Alexandria's convention:
//   jj workspace add --colocate --no-pager <parent>/<repo>-ws-<slug> --name <repo>-ws-<slug>
// Never runs `git worktree add` in a `jj` repository.

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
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

export function createJjWorkspace(repoPath: string, taskId: string, title: string): CreatedJjWorkspace {
	const resolvedRepo = resolve(repoPath);
	if (!existsSync(join(resolvedRepo, ".jj"))) {
		throw invalid("args", `Repository does not have a .jj directory: ${resolvedRepo}`);
	}
	const repoName = basename(resolvedRepo);
	const wsName = `${repoName}-ws-${shortSlug(taskId, title)}`;
	const wsPath = join(dirname(resolvedRepo), wsName);
	if (existsSync(wsPath)) {
		throw invalid("args", `jj workspace path already exists: ${wsPath}`);
	}
	execFileSync("jj", ["workspace", "add", "--colocate", "--no-pager", wsPath, "--name", wsName], {
		cwd: resolvedRepo,
		encoding: "utf8",
		timeout: 30_000,
	});
	return { name: wsName, path: wsPath };
}

export function cleanupJjWorkspace(repoPath: string, wsName: string, wsPath: string): { removedPath: string | null } {
	const resolvedRepo = resolve(repoPath);
	const resolvedWs = resolve(wsPath);
	if (existsSync(resolvedWs)) {
		const statusOut = execFileSync("jj", ["status", "--no-pager"], {
			cwd: resolvedWs,
			encoding: "utf8",
			timeout: 15_000,
		});
		if (!/The working copy has no changes/i.test(statusOut)) {
			throw invalid(
				"args",
				`jj workspace "${wsName}" has uncommitted changes. Commit, squash, or abandon them before cleaning up.`,
			);
		}
	}
	if (existsSync(join(resolvedRepo, ".jj"))) {
		try {
			execFileSync("jj", ["workspace", "forget", "--no-pager", wsName], {
				cwd: resolvedRepo,
				encoding: "utf8",
				timeout: 15_000,
			});
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			if (!/no such workspace|doesn't exist/i.test(msg)) throw err;
		}
	}
	if (existsSync(resolvedWs) && statSync(resolvedWs).isDirectory()) {
		rmSync(resolvedWs, { recursive: true, force: true });
		return { removedPath: resolvedWs };
	}
	return { removedPath: null };
}
