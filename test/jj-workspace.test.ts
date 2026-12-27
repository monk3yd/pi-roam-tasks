import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { cleanupJjWorkspace, createJjWorkspace, discoverRepos } from "../jj-workspace.ts";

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
		mkdirSync(repoDir, { recursive: true });
		execFileSync("jj", ["git", "init", "--colocate", "--no-pager"], { cwd: repoDir, encoding: "utf8" });
		execFileSync("jj", ["config", "set", "--repo", "user.name", "Test"], { cwd: repoDir });
		execFileSync("jj", ["config", "set", "--repo", "user.email", "test@example.com"], { cwd: repoDir });
		writeFileSync(join(repoDir, "README.md"), "hello\n", "utf8");
		execFileSync("jj", ["commit", "-m", "init", "--no-pager"], { cwd: repoDir, encoding: "utf8" });

		const ws = createJjWorkspace(repoDir, "01a2b3c4d5e6", "Add feature");
		assert.equal(existsSync(ws.path), true);
		assert.equal(existsSync(join(ws.path, ".jj")), true);
		assert.equal(existsSync(join(ws.path, ".git")), true);
		assert.match(ws.name, /^demo-ws-add-feature-/);

		writeFileSync(join(ws.path, "dirty.txt"), "uncommitted\n", "utf8");
		assert.throws(() => cleanupJjWorkspace(repoDir, ws.name, ws.path), /uncommitted changes/i);
		assert.equal(existsSync(ws.path), true);

		rmSync(join(ws.path, "dirty.txt"));
		const cleaned = cleanupJjWorkspace(repoDir, ws.name, ws.path);
		assert.equal(cleaned.removedPath, ws.path);
		assert.equal(existsSync(ws.path), false);
		const wsList = execFileSync("jj", ["workspace", "list", "--no-pager"], { cwd: repoDir, encoding: "utf8" });
		assert.doesNotMatch(wsList, new RegExp(ws.name));
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
