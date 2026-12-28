// The task list kind on the server: CRUD operations, initial tasks on make, and Viewer read-only enforcement.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
	BACKGROUND_CONTEXT as context,
	PI_WORKSPACE,
	SelectionList,
	type SessionId,
	until,
} from "@earendil-works/pi-roam/v1";
import { type KindServer, kindServer, within } from "@earendil-works/pi-roam/v1/testing";
import { AllTaskLists, TaskListKind } from "../contract.ts";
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
