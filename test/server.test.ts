// The task list kind on the server: CRUD operations, initial tasks on make, and Viewer read-only enforcement.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
	constant,
	BACKGROUND_CONTEXT as context,
	defineFacet,
	PI_WORKSPACE,
	SelectionList,
	type SessionId,
	until,
} from "@earendil-works/pi-roam/v1";
import { SessionAccess } from "@earendil-works/pi-roam/v1/server";
import { type KindServer, kindServer, within } from "@earendil-works/pi-roam/v1/testing";
import { AllTaskLists, TaskListKind } from "../contract.ts";
import { createJjWorkspace } from "../jj-workspace.ts";
import { tasksPlugin } from "../plugin.ts";
import tasksServer from "../server.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

let k: KindServer<typeof TaskListKind>;
beforeEach(async () => {
	k = await kindServer({ name: tasksPlugin.name, root: ROOT, server: tasksServer }, TaskListKind, context);
});
afterEach(() => k.close());

it("adds, updates, and removes tasks for a Participant (Write)", async () => {
	const ann = await k.person("Ann");
	const list = await k.thingIn(k.pi);
	await k.role(k.pi, list, { kind: "person", person: ann.person }, "participant");
	await k.holding(ann, k.pi, list, async (ref, ctx) => {
		const { task } = await ref.add!({ title: "Write tests", notes: "Cover CRUD" }, ctx);
		assert.equal(task.title, "Write tests");
		assert.equal(task.notes, "Cover CRUD");
		assert.equal(task.status, "todo");

		await until(ref.tasks!, (items) => items.length === 1, within("task added", ctx));

		const { task: updated } = await ref.update!(
			{ id: task.id, status: "in_progress", assignee: "worker-1", notes: null },
			ctx,
		);
		assert.equal(updated.status, "in_progress");
		assert.equal(updated.assignee, "worker-1");
		assert.equal(updated.notes, undefined);

		await until(
			ref.tasks!,
			(items) => items.length === 1 && items[0]?.status === "in_progress",
			within("task updated", ctx),
		);

		const { removed } = await ref.remove!({ id: task.id }, ctx);
		assert.equal(removed, true);
		await until(ref.tasks!, (items) => items.length === 0, within("task removed", ctx));
	});
});

it("lets a Viewer read tasks, not mutate them", async () => {
	const ann = await k.person("Ann");
	const list = await k.thingIn(k.pi, "Seeded", { tasks: [{ title: "Seeded task" }] });
	await k.role(k.pi, list, { kind: "person", person: ann.person }, "viewer");
	await k.holding(ann, k.pi, list, async (ref, ctx) => {
		assert.equal(ref.add, undefined);
		assert.equal(ref.update, undefined);
		assert.equal(ref.remove, undefined);
		assert.equal(ref.delegate, undefined);
		assert.equal(ref.approveAndMerge, undefined);
		const items = await until(ref.tasks!, (rows) => rows.length === 1, within("seeded task", ctx));
		assert.equal(items[0]?.title, "Seeded task");
	});
});

it("lists task lists across Pi and child workspaces via AllTaskLists selection", async () => {
	const child = await k.workspace("01a00000-0000-7000-8000-000000000001" as SessionId);
	const rootList = await k.thingIn(k.pi, "Root tasks");
	const childList = await k.thingIn(child, "Child tasks");

	await k.host.root(async (ctx) => {
		const ref = await ctx.get(SelectionList, {
			screen: "test-all-lists",
			selection: AllTaskLists.name,
			workspace: PI_WORKSPACE,
		});
		const page = await until(ref.list, (r) => r.rows.length === 2, within("all task lists", ctx));
		const byId = new Map(page.rows.map((r) => [r.row, r]));
		assert.equal(byId.get(rootList)?.name, "Root tasks");
		assert.equal(byId.get(rootList)?.parent, k.pi);
		assert.equal(byId.get(childList)?.name, "Child tasks");
		assert.equal(byId.get(childList)?.parent, child);
	}, context);
});

it("exposes inSession=false and coordinatorAvailable matching bridge presence", async () => {
	const bridgeSym = Symbol.for("badlogic.coordinator.bridge");
	const globals = globalThis as Record<symbol, unknown>;
	const prev = globals[bridgeSym];
	try {
		delete globals[bridgeSym];
		const ann = await k.person("Ann");
		const list = await k.thingIn(k.pi);
		await k.role(k.pi, list, { kind: "person", person: ann.person }, "participant");
		await k.holding(ann, k.pi, list, async (ref, ctx) => {
			assert.equal(await until(ref.inSession!, () => true, within("inSession", ctx)), false);
			assert.equal(await until(ref.coordinatorAvailable!, () => true, within("coord off", ctx)), false);
		});

		globals[bridgeSym] = {
			dispatchThread: async () => ({ ok: true, coordinator: "c1", thread: "01a00000-0000-7000-8000-000000000099" }),
		};
		await k.holding(ann, k.pi, list, async (ref, ctx) => {
			assert.equal(await until(ref.coordinatorAvailable!, () => true, within("coord on", ctx)), true);
		});
	} finally {
		if (prev === undefined) delete globals[bridgeSym];
		else globals[bridgeSym] = prev;
	}
});

it("passes targetRepo folder to coordinator bridge on dispatchToCoordinator", async () => {
	const bridgeSym = Symbol.for("badlogic.coordinator.bridge");
	const globals = globalThis as Record<symbol, unknown>;
	const prev = globals[bridgeSym];
	const calls: Array<{ coordinator?: string; title: string; brief: string; words?: string; folder?: string }> = [];
	const tempRoot = mkdtempSync(join(tmpdir(), "tasks-dispatch-"));
	const repoDir = join(tempRoot, "my-repo");
	mkdirSync(repoDir);
	try {
		globals[bridgeSym] = {
			dispatchThread: async (args: {
				coordinator?: string;
				title: string;
				brief: string;
				words?: string;
				folder?: string;
			}) => {
				calls.push(args);
				return {
					ok: true,
					coordinator: "01a00000-0000-7000-8000-0000000000aa",
					thread: "01a00000-0000-7000-8000-0000000000bb" as SessionId,
				};
			},
		};
		const ann = await k.person("Ann");
		const list = await k.thingIn(k.pi);
		await k.role(k.pi, list, { kind: "person", person: ann.person }, "participant");
		await k.holding(ann, k.pi, list, async (ref, ctx) => {
			const { task } = await ref.add!(
				{ title: "Fix repo bug", notes: "Check edge case", targetRepo: repoDir, useJjWorkspace: false },
				ctx,
			);
			const res = await ref.dispatchToCoordinator!({ id: task.id }, ctx);
			assert.equal(res.task.status, "in_progress");
			assert.equal(res.thread, "01a00000-0000-7000-8000-0000000000bb");
			assert.equal(calls.length, 1);
			assert.equal(calls[0]?.folder, repoDir);
			assert.equal(calls[0]?.words, "Check edge case");
			assert.equal(calls[0]?.title, "Fix repo bug");
		});
	} finally {
		if (prev === undefined) delete globals[bridgeSym];
		else globals[bridgeSym] = prev;
		rmSync(tempRoot, { recursive: true, force: true });
	}
});

it("persists jj workspace metadata before coordinator dispatch and reuses it on retry", async () => {
	const bridgeSym = Symbol.for("badlogic.coordinator.bridge");
	const globals = globalThis as Record<symbol, unknown>;
	const prev = globals[bridgeSym];
	const calls: Array<{ folder?: string }> = [];
	let shouldFail = true;
	const tempRoot = mkdtempSync(join(tmpdir(), "tasks-jj-retry-"));
	const repoDir = join(tempRoot, "my-jj-repo");
	mkdirSync(repoDir, { recursive: true });
	execFileSync("jj", ["git", "init", "--colocate", "--no-pager"], { cwd: repoDir, encoding: "utf8" });
	execFileSync("jj", ["config", "set", "--repo", "user.name", "Test"], { cwd: repoDir });
	execFileSync("jj", ["config", "set", "--repo", "user.email", "test@example.com"], { cwd: repoDir });
	writeFileSync(join(repoDir, "README.md"), "hello\n", "utf8");
	execFileSync("jj", ["commit", "-m", "init", "--no-pager"], { cwd: repoDir, encoding: "utf8" });
	try {
		globals[bridgeSym] = {
			dispatchThread: async (args: { folder?: string }) => {
				calls.push(args);
				if (shouldFail) {
					return { ok: false, error: "Temporary coordinator error" };
				}
				return {
					ok: true,
					coordinator: "01a00000-0000-7000-8000-0000000000aa",
					thread: "01a00000-0000-7000-8000-0000000000cc" as SessionId,
				};
			},
		};

		const ann = await k.person("Ann");
		const list = await k.thingIn(k.pi);
		await k.role(k.pi, list, { kind: "person", person: ann.person }, "participant");
		await k.holding(ann, k.pi, list, async (ref, ctx) => {
			const { task } = await ref.add!(
				{ title: "Isolated task", notes: "Test retry", targetRepo: repoDir, useJjWorkspace: true },
				ctx,
			);

			await assert.rejects(() => ref.dispatchToCoordinator!({ id: task.id }, ctx), /Temporary coordinator error/);

			// Workspace metadata must already be persisted even though dispatch failed, and status stays todo.
			const afterFail = await until(
				ref.tasks!,
				(rows) => rows.length === 1 && Boolean(rows[0]?.jjWorkspacePath),
				within("persisted jj workspace on failure", ctx),
			);
			const saved = afterFail[0]!;
			assert.equal(saved.status, "todo");
			assert.equal(saved.sessionId, undefined);
			assert.ok(saved.jjWorkspaceName);
			assert.ok(saved.jjWorkspacePath);
			assert.equal(existsSync(saved.jjWorkspacePath), true);
			assert.equal(calls[0]?.folder, saved.jjWorkspacePath);

			// Retrying succeeds and reuses the exact same workspace.
			shouldFail = false;
			const retried = await ref.dispatchToCoordinator!({ id: task.id }, ctx);
			assert.equal(retried.task.status, "in_progress");
			assert.equal(retried.task.jjWorkspaceName, saved.jjWorkspaceName);
			assert.equal(retried.task.jjWorkspacePath, saved.jjWorkspacePath);
			assert.equal(calls.length, 2);
			assert.equal(calls[1]?.folder, saved.jjWorkspacePath);

			// Cleanup removes both workspace registration and directory on disk.
			const cleaned = await ref.cleanupWorkspace!({ id: task.id }, ctx);
			assert.equal(cleaned.removedPath, saved.jjWorkspacePath);
			assert.equal(cleaned.task.jjWorkspaceName, undefined);
			assert.equal(cleaned.task.jjWorkspacePath, undefined);
			assert.equal(existsSync(saved.jjWorkspacePath), false);
		});
	} finally {
		if (prev === undefined) delete globals[bridgeSym];
		else globals[bridgeSym] = prev;
		rmSync(tempRoot, { recursive: true, force: true });
	}
});

it("reuses an unpersisted valid colocated workspace for the same task on dispatchToCoordinator", async () => {
	const bridgeSym = Symbol.for("badlogic.coordinator.bridge");
	const globals = globalThis as Record<symbol, unknown>;
	const prev = globals[bridgeSym];
	const calls: Array<{ folder?: string }> = [];
	const tempRoot = mkdtempSync(join(tmpdir(), "tasks-jj-unpersisted-"));
	const repoDir = join(tempRoot, "my-jj-repo");
	mkdirSync(repoDir, { recursive: true });
	execFileSync("jj", ["git", "init", "--colocate", "--no-pager"], { cwd: repoDir, encoding: "utf8" });
	execFileSync("jj", ["config", "set", "--repo", "user.name", "Test"], { cwd: repoDir });
	execFileSync("jj", ["config", "set", "--repo", "user.email", "test@example.com"], { cwd: repoDir });
	writeFileSync(join(repoDir, "README.md"), "hello\n", "utf8");
	execFileSync("jj", ["commit", "-m", "init", "--no-pager"], { cwd: repoDir, encoding: "utf8" });
	try {
		globals[bridgeSym] = {
			dispatchThread: async (args: { folder?: string }) => {
				calls.push(args);
				return {
					ok: true,
					coordinator: "01a00000-0000-7000-8000-0000000000aa",
					thread: "01a00000-0000-7000-8000-0000000000dd" as SessionId,
				};
			},
		};

		const ann = await k.person("Ann");
		const list = await k.thingIn(k.pi);
		await k.role(k.pi, list, { kind: "person", person: ann.person }, "participant");
		await k.holding(ann, k.pi, list, async (ref, ctx) => {
			const { task } = await ref.add!({ title: "Preexisting ws", targetRepo: repoDir, useJjWorkspace: true }, ctx);
			const pre = createJjWorkspace(repoDir, task.id, task.title);

			const res = await ref.dispatchToCoordinator!({ id: task.id }, ctx);
			assert.equal(res.task.jjWorkspaceName, pre.name);
			assert.equal(res.task.jjWorkspacePath, pre.path);
			assert.equal(calls.length, 1);
			assert.equal(calls[0]?.folder, pre.path);

			const cleaned = await ref.cleanupWorkspace!({ id: task.id }, ctx);
			assert.equal(cleaned.removedPath, pre.path);
			assert.equal(existsSync(pre.path), false);
		});
	} finally {
		if (prev === undefined) delete globals[bridgeSym];
		else globals[bridgeSym] = prev;
		rmSync(tempRoot, { recursive: true, force: true });
	}
});

it("validates approveAndMerge requires review status, linked sessionId, send permission, and handles unreachable sessions", async () => {
	const allowedSession = "01a00000-0000-7000-8000-0000000000aa" as SessionId;
	const deniedSession = "01a00000-0000-7000-8000-0000000000bb" as SessionId;

	const mockAccess = {
		name: "test.session-access-mock",
		facet: defineFacet((host) => {
			host.serve(SessionAccess, (({ session }: { session: SessionId }) => ({
				answer: constant(
					session === deniedSession
						? { role: "viewer", ticks: ["read"] }
						: { role: "participant", ticks: ["read", "send"] },
				),
			})) as never);
		}),
	};

	const ks = await kindServer({ name: tasksPlugin.name, root: ROOT, server: tasksServer }, TaskListKind, context, [
		mockAccess as never,
	]);
	try {
		const ann = await ks.person("Ann");
		const list = await ks.thingIn(ks.pi, "Merge board");
		await ks.role(ks.pi, list, { kind: "person", person: ann.person }, "participant");
		await ks.holding(ann, ks.pi, list, async (ref, ctx) => {
			const { task } = await ref.add!({ title: "Ship feature" }, ctx);

			// Not in review
			await assert.rejects(() => ref.approveAndMerge!({ id: task.id, requestId: "req-1" }, ctx), /review/i);

			// In review without sessionId
			await ref.update!({ id: task.id, status: "review" }, ctx);
			await assert.rejects(() => ref.approveAndMerge!({ id: task.id, requestId: "req-2" }, ctx), /linked session/i);

			// Denied send permission
			await ref.update!({ id: task.id, sessionId: deniedSession }, ctx);
			await assert.rejects(() => ref.approveAndMerge!({ id: task.id, requestId: "req-3" }, ctx), /may not send/i);

			// Unreachable worker session fails gracefully and leaves task in review
			await ref.update!({ id: task.id, sessionId: allowedSession }, ctx);
			await assert.rejects(
				() => ref.approveAndMerge!({ id: task.id, requestId: "req-4" }, ctx),
				/could not send merge order/i,
			);

			const items = await until(ref.tasks!, () => true, within("tasks after failed merge order", ctx));
			assert.equal(items.find((item) => item.id === task.id)?.status, "review");
		});
	} finally {
		await ks.close();
	}
});

it("stamps completedAt on transition to done, preserves it across done edits, and clears it when leaving done", async () => {
	const ks = await kindServer({ name: tasksPlugin.name, root: ROOT, server: tasksServer }, TaskListKind, context);
	try {
		const ann = await ks.person("Ann");
		const list = await ks.thingIn(ks.pi, "Done timestamps");
		await ks.role(ks.pi, list, { kind: "person", person: ann.person }, "participant");
		await ks.holding(ann, ks.pi, list, async (ref, ctx) => {
			const { task: seededDone } = await ref.add!({ title: "Already done", status: "done" }, ctx);
			assert.equal(typeof seededDone.completedAt, "number");
			assert.equal(seededDone.completedAt, seededDone.createdAt);

			const { task } = await ref.add!({ title: "Finish report" }, ctx);
			assert.equal(task.completedAt, undefined);

			const { task: movedDone } = await ref.update!({ id: task.id, status: "done" }, ctx);
			assert.equal(typeof movedDone.completedAt, "number");
			const stampedAt = movedDone.completedAt!;

			await new Promise((resolve) => setTimeout(resolve, 15));
			const { task: editedDone } = await ref.update!({ id: task.id, title: "Finish Q4 report" }, ctx);
			assert.equal(editedDone.completedAt, stampedAt);
			assert.ok(editedDone.updatedAt > stampedAt);

			const { task: reopened } = await ref.update!({ id: task.id, status: "in_progress" }, ctx);
			assert.equal(reopened.completedAt, undefined);
		});
	} finally {
		await ks.close();
	}
});

it("adds, updates, trims, and clears jj workspace and repo metadata fields", async () => {
	const ann = await k.person("Ann");
	const list = await k.thingIn(k.pi, "Workspace metadata");
	await k.role(k.pi, list, { kind: "person", person: ann.person }, "participant");
	await k.holding(ann, k.pi, list, async (ref, ctx) => {
		const { task: added } = await ref.add!(
			{
				title: "Retroactive review task",
				status: "review",
				priority: "high",
				source: "tech-watchlist",
				sourceRef: "  gh:item-42  ",
				targetRepo: "  /home/user/drive/alexandria  ",
				useJjWorkspace: true,
				jjWorkspaceName: "  alexandria-ws-howaboua  ",
				jjWorkspacePath: "  /home/user/drive/alexandria-ws-howaboua  ",
			},
			ctx,
		);
		assert.equal(added.status, "review");
		assert.equal(added.priority, "high");
		assert.equal(added.source, "tech-watchlist");
		assert.equal(added.sourceRef, "gh:item-42");
		assert.equal(added.targetRepo, "/home/user/drive/alexandria");
		assert.equal(added.useJjWorkspace, true);
		assert.equal(added.jjWorkspaceName, "alexandria-ws-howaboua");
		assert.equal(added.jjWorkspacePath, "/home/user/drive/alexandria-ws-howaboua");

		const { task: blankIgnored } = await ref.add!(
			{
				title: "Blank workspace strings",
				jjWorkspaceName: "   ",
				jjWorkspacePath: "",
			},
			ctx,
		);
		assert.equal(blankIgnored.status, "todo");
		assert.equal(blankIgnored.jjWorkspaceName, undefined);
		assert.equal(blankIgnored.jjWorkspacePath, undefined);

		const { task: attached } = await ref.update!(
			{
				id: blankIgnored.id,
				priority: "low",
				source: "manual",
				sourceRef: "  ref-1  ",
				targetRepo: "  /home/user/drive/repo  ",
				useJjWorkspace: true,
				jjWorkspaceName: "  repo-ws-demo  ",
				jjWorkspacePath: "  /home/user/drive/repo-ws-demo  ",
			},
			ctx,
		);
		assert.equal(attached.priority, "low");
		assert.equal(attached.source, "manual");
		assert.equal(attached.sourceRef, "ref-1");
		assert.equal(attached.targetRepo, "/home/user/drive/repo");
		assert.equal(attached.useJjWorkspace, true);
		assert.equal(attached.jjWorkspaceName, "repo-ws-demo");
		assert.equal(attached.jjWorkspacePath, "/home/user/drive/repo-ws-demo");

		const { task: cleared } = await ref.update!(
			{
				id: attached.id,
				priority: null,
				source: null,
				sourceRef: null,
				targetRepo: null,
				jjWorkspaceName: null,
				jjWorkspacePath: null,
			},
			ctx,
		);
		assert.equal(cleared.priority, undefined);
		assert.equal(cleared.source, undefined);
		assert.equal(cleared.sourceRef, undefined);
		assert.equal(cleared.targetRepo, undefined);
		assert.equal(cleared.jjWorkspaceName, undefined);
		assert.equal(cleared.jjWorkspacePath, undefined);

		const { task: clearedByEmpty } = await ref.update!(
			{
				id: added.id,
				jjWorkspaceName: "   ",
				jjWorkspacePath: "",
			},
			ctx,
		);
		assert.equal(clearedByEmpty.jjWorkspaceName, undefined);
		assert.equal(clearedByEmpty.jjWorkspacePath, undefined);
		assert.equal(clearedByEmpty.targetRepo, "/home/user/drive/alexandria");
	});
});
