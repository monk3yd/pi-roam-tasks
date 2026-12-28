import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { cleanupJjWorkspace, createJjWorkspace, discoverRepos, isValidColocatedJjWorkspace } from "../jj-workspace.ts";

function initColocatedJjRepo(repoDir: string): void {
	mkdirSync(repoDir, { recursive: true });
	execFileSync("jj", ["git", "init", "--colocate", "--no-pager"], { cwd: repoDir, encoding: "utf8" });
	execFileSync("jj", ["config", "set", "--repo", "user.name", "Test"], { cwd: repoDir });
	execFileSync("jj", ["config", "set", "--repo", "user.email", "test@example.com"], { cwd: repoDir });
	writeFileSync(join(repoDir, "README.md"), "hello\n", "utf8");
	execFileSync("jj", ["commit", "-m", "init", "--no-pager"], { cwd: repoDir, encoding: "utf8" });
}

it("discovers jj/git repos and ignores sibling -ws- checkouts", () => {
	const root = mkdtempSync(join(tmpdir(), "tasks-repos-"));
	try {
		mkdirSync(join(root, "alexandria/.jj"), { recursive: true });
		mkdirSync(join(root, "alexandria/.git"), { recursive: true });
		mkdirSync(join(root, "alexandria-ws-abc123/.jj"), { recursive: true });
		mkdirSync(join(root, "plain-git/.git"), { recursive: true });
		mkdirSync(join(root, "notes-only"), { recursive: true });

		assert.deepEqual(
			discoverRepos(root).map((r) => ({ name: r.name, hasJj: r.hasJj, hasGit: r.hasGit })),
			[
				{ name: "alexandria", hasJj: true, hasGit: true },
				{ name: "plain-git", hasJj: false, hasGit: true },
			],
		);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

it("creates a colocated sibling jj workspace, refuses dirty cleanup, and cleans cleanly", () => {
	const root = mkdtempSync(join(tmpdir(), "tasks-jj-"));
	try {
		const repoDir = join(root, "demo");
		initColocatedJjRepo(repoDir);

		const ws = createJjWorkspace(repoDir, "01a2b3c4d5e6", "Add feature");
		assert.equal(existsSync(ws.path), true);
		assert.equal(existsSync(join(ws.path, ".jj")), true);
		assert.equal(existsSync(join(ws.path, ".git")), true);
		assert.match(ws.name, /^demo-ws-add-feature-/);
		assert.equal(isValidColocatedJjWorkspace(repoDir, ws.name, ws.path), true);

		writeFileSync(join(ws.path, "dirty.txt"), "uncommitted\n", "utf8");
		assert.throws(() => cleanupJjWorkspace(repoDir, ws.name, ws.path), /uncommitted changes/i);
		assert.equal(existsSync(ws.path), true);

		rmSync(join(ws.path, "dirty.txt"));
		const cleaned = cleanupJjWorkspace(repoDir, ws.name, ws.path);
		assert.equal(cleaned.removedPath, ws.path);
		assert.equal(existsSync(ws.path), false);
		const wsList = execFileSync("jj", ["workspace", "list", "--no-pager"], { cwd: repoDir, encoding: "utf8" });
		assert.doesNotMatch(wsList, new RegExp(ws.name));
		const wtList = execFileSync("git", ["worktree", "list"], { cwd: repoDir, encoding: "utf8" });
		assert.doesNotMatch(wtList, new RegExp(ws.name));
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

it("reuses a valid existing colocated workspace for the same repo/task and refuses unrelated paths", () => {
	const root = mkdtempSync(join(tmpdir(), "tasks-jj-reuse-"));
	try {
		const repoDir = join(root, "demo");
		const otherRepoDir = join(root, "other");
		initColocatedJjRepo(repoDir);
		initColocatedJjRepo(otherRepoDir);

		const first = createJjWorkspace(repoDir, "01a2b3c4d5e6", "Retry task");
		const reused = createJjWorkspace(repoDir, "01a2b3c4d5e6", "Retry task");
		assert.deepEqual(reused, first);
		assert.equal(isValidColocatedJjWorkspace(otherRepoDir, first.name, first.path), false);

		// Stray non-jj directory at the target path must still throw.
		const strayPath = join(root, "demo-ws-stray-dir-c4d5e6");
		mkdirSync(strayPath, { recursive: true });
		assert.throws(() => createJjWorkspace(repoDir, "01a2b3c4d5e6", "Stray dir"), /already exists/i);
		assert.equal(isValidColocatedJjWorkspace(repoDir, "demo-ws-stray-dir-c4d5e6", strayPath), false);

		// A standalone jj repo at the target path (not linked to repoDir) must also throw.
		const foreignPath = join(root, "demo-ws-foreign-repo-c4d5e6");
		initColocatedJjRepo(foreignPath);
		assert.throws(() => createJjWorkspace(repoDir, "01a2b3c4d5e6", "Foreign repo"), /already exists/i);

		const cleaned = cleanupJjWorkspace(repoDir, first.name, first.path);
		assert.equal(cleaned.removedPath, first.path);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

it("handles already-forgotten stray dir and already-deleted workspace dir cleanly", () => {
	const root = mkdtempSync(join(tmpdir(), "tasks-jj-edge-"));
	try {
		const repoDir = join(root, "demo");
		initColocatedJjRepo(repoDir);

		// Forgotten from jj, directory left on disk.
		const ws1 = createJjWorkspace(repoDir, "01a2b3c4d501", "Forgotten");
		execFileSync("jj", ["workspace", "forget", "--no-pager", ws1.name], { cwd: repoDir, encoding: "utf8" });
		assert.equal(existsSync(ws1.path), true);
		const res1 = cleanupJjWorkspace(repoDir, ws1.name, ws1.path);
		assert.equal(res1.removedPath, ws1.path);
		assert.equal(existsSync(ws1.path), false);

		// Directory deleted from disk, still registered in jj.
		const ws2 = createJjWorkspace(repoDir, "01a2b3c4d502", "Deleted dir");
		rmSync(ws2.path, { recursive: true, force: true });
		const res2 = cleanupJjWorkspace(repoDir, ws2.name, ws2.path);
		assert.equal(res2.removedPath, null);
		const wsList = execFileSync("jj", ["workspace", "list", "--no-pager"], { cwd: repoDir, encoding: "utf8" });
		assert.doesNotMatch(wsList, new RegExp(ws2.name));
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

it("uses jj workspace remove when supported and falls back to forget + rm when unsupported", () => {
	const root = mkdtempSync(join(tmpdir(), "tasks-jj-shim-"));
	const prevPath = process.env.PATH ?? "";
	try {
		const realJj = execFileSync("which", ["jj"], { encoding: "utf8" }).trim();
		const repoDir = join(root, "demo");
		initColocatedJjRepo(repoDir);

		const shimDir = join(root, "bin");
		mkdirSync(shimDir, { recursive: true });
		const logFile = join(root, "jj-calls.log");
		const shimPath = join(shimDir, "jj");
		writeFileSync(
			shimPath,
			`#!/usr/bin/env bash
echo "$*" >> "${logFile}"
if [[ "$1" == "workspace" && "$2" == "remove" && "\${FAKE_NO_REMOVE:-0}" == "1" ]]; then
  echo "error: unrecognized subcommand 'remove'" >&2
  exit 2
fi
exec "${realJj}" "$@"
`,
			"utf8",
		);
		chmodSync(shimPath, 0o755);
		process.env.PATH = `${shimDir}:${prevPath}`;

		// Case 1: supported -> calls `jj workspace remove`, not `forget`.
		const ws1 = createJjWorkspace(repoDir, "01a2b3c4d511", "Supported");
		const res1 = cleanupJjWorkspace(repoDir, ws1.name, ws1.path);
		assert.equal(res1.removedPath, ws1.path);
		assert.equal(existsSync(ws1.path), false);
		const calls1 = readFileSync(logFile, "utf8");
		assert.match(calls1, new RegExp(`workspace remove --no-pager ${ws1.name}`));
		assert.doesNotMatch(calls1, new RegExp(`workspace forget --no-pager ${ws1.name}`));

		// Case 2: unsupported -> falls back to `jj workspace forget` and removes dir.
		writeFileSync(logFile, "", "utf8");
		const ws2 = createJjWorkspace(repoDir, "01a2b3c4d512", "Fallback");
		process.env.FAKE_NO_REMOVE = "1";
		const res2 = cleanupJjWorkspace(repoDir, ws2.name, ws2.path);
		assert.equal(res2.removedPath, ws2.path);
		assert.equal(existsSync(ws2.path), false);
		const calls2 = readFileSync(logFile, "utf8");
		assert.match(calls2, new RegExp(`workspace remove --no-pager ${ws2.name}`));
		assert.match(calls2, new RegExp(`workspace forget --no-pager ${ws2.name}`));
		const wsList = execFileSync(realJj, ["workspace", "list", "--no-pager"], { cwd: repoDir, encoding: "utf8" });
		assert.doesNotMatch(wsList, new RegExp(ws2.name));
	} finally {
		delete process.env.FAKE_NO_REMOVE;
		process.env.PATH = prevPath;
		rmSync(root, { recursive: true, force: true });
	}
});
