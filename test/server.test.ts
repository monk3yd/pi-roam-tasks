// The task list kind on the server: CRUD operations, initial tasks on make, and Viewer read-only enforcement.

import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, until } from "@earendil-works/pi-roam/v1";
import { type KindServer, kindServer, within } from "@earendil-works/pi-roam/v1/testing";
import { TaskListKind } from "../contract.ts";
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
