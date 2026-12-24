// The task list kind on the server: stores each list's tasks in a `thingValue` (persisted, versioned, and retired with
// the list), serves CRUD methods, and delegates tasks to either the current session's agent or a newly created session
// in the workspace.

import {
	arr,
	type Ctx,
	callerKeyOf,
	defineFacet,
	type EpochMs,
	forbidden,
	invalid,
	type PiRoamPrincipal,
	type SessionId,
	sessionOf,
	until,
	uuidv7,
} from "@earendil-works/pi-roam/v1";
import {
	callerKey,
	Gives,
	makeWorkspace,
	ServerRuntime,
	SessionAccess,
	Things,
	thingServer,
	WorkspaceKindOf,
} from "@earendil-works/pi-roam/v1/server";
import { SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { type DelegateArgs, Task, type TaskId, type TaskInput, TaskListKind, type TaskUpdate } from "./contract.ts";
import { messages } from "./messages.ts";
import { tasksPlugin } from "./plugin.ts";

/** Each task list's ordered array of tasks: empty until tasks are added. */
const TasksValue = tasksPlugin.thingValue(TaskListKind, "tasks", {
	version: 1,
	schema: arr(Task),
	empty: [],
});

export default defineFacet((host) => {
	const listHandles = new Map<
		string,
		{
			tasks: ReturnType<typeof TasksValue.at>;
			delegate: (
				args: { id: TaskId; prompt?: string; requestId: string },
				ctx: Ctx<PiRoamPrincipal>,
			) => Promise<{ task: Task; session: SessionId }>;
		}
	>();
	(globalThis as Record<symbol, unknown>)[Symbol.for("monk3yd.tasks.bridge")] = {
		async addIdempotent(
			args: { listWorkspace: string; listThing: string; title: string; notes: string; marker: string },
			ctx: Ctx<PiRoamPrincipal>,
		): Promise<{ ok: boolean; duplicate?: boolean; task?: Task; error?: string }> {
			const handle = listHandles.get(args.listThing);
			if (!handle) return { ok: false, error: "Task list is not active yet — open Tasks once and retry." };
			try {
				let foundDup: Task | undefined;
				let createdTask: Task | undefined;
				await handle.tasks.update((list) => {
					const dup = list.find((t) => (t.notes ?? "").includes(args.marker));
					if (dup) {
						foundDup = dup;
						return list;
					}
					const created = createTask({ title: args.title, notes: args.notes }, Date.now() as EpochMs);
					createdTask = created;
					return [...list, created];
				}, ctx);
				if (foundDup) return { ok: true, duplicate: true, task: foundDup };
				return { ok: true, duplicate: false, task: createdTask };
			} catch (err) {
				return { ok: false, error: err instanceof Error ? err.message : String(err) };
			}
		},
		async delegate(
			args: { listWorkspace: string; listThing: string; taskId: string; prompt?: string },
			ctx: Ctx<PiRoamPrincipal>,
		): Promise<{ ok: boolean; sessionId?: string; error?: string }> {
			const handle = listHandles.get(args.listThing);
			if (!handle) return { ok: false, error: "Task list is not active yet." };
			try {
				const res = await handle.delegate(
					{
						id: args.taskId as TaskId,
						...(args.prompt?.trim() ? { prompt: args.prompt.trim().slice(0, 2000) } : {}),
						requestId: `routine-task:${args.taskId}`,
					},
					ctx,
				);
				return { ok: true, sessionId: res.session };
			} catch (err) {
				return { ok: false, error: err instanceof Error ? err.message : String(err) };
			}
		},
	};
	thingServer(host, TaskListKind, {
		values: [TasksValue],
		making: async ({ thing, input }, ctx) => {
			if (!input.tasks || input.tasks.length === 0) return;
			const now = Date.now() as EpochMs;
			const initial = input.tasks.map((item) => createTask(item, now));
			await TasksValue.start(thing, initial, ctx);
		},
		implement: ({ thing, workspace, caller, self }) => {
			const tasks = TasksValue.at(self, thing);
			const given = self.get(Gives, { workspace, callerKey: callerKeyOf(caller) }).answers;
			const place = self.get(WorkspaceKindOf, { workspace }).kind;
			const runtime = self.registry(ServerRuntime);

			const impl = {
				tasks: () => tasks.value,

				add: async (args: TaskInput, ctx: Ctx<PiRoamPrincipal>) => {
					const now = Date.now() as EpochMs;
					const created = createTask(args, now);
					await tasks.update((list) => [...list, created], ctx);
					return { task: created };
				},

				update: async (args: TaskUpdate, ctx: Ctx<PiRoamPrincipal>) => {
					let updated: Task | undefined;
					await tasks.update((list) => {
						const idx = list.findIndex((item) => item.id === args.id);
						if (idx === -1) throw taskNotFound(args.id);
						const prev = list[idx]!;
						const next: Task = {
							...prev,
							...(args.title !== undefined ? { title: args.title.trim() || prev.title } : {}),
							...(args.status !== undefined ? { status: args.status } : {}),
							updatedAt: Date.now() as EpochMs,
						};
						if (args.notes === null) {
							delete next.notes;
						} else if (args.notes !== undefined) {
							const trimmed = args.notes.trim();
							if (trimmed.length > 0) next.notes = trimmed;
							else delete next.notes;
						}
						if (args.assignee === null) {
							delete next.assignee;
						} else if (args.assignee !== undefined) {
							const trimmed = args.assignee.trim();
							if (trimmed.length > 0) next.assignee = trimmed;
							else delete next.assignee;
						}
						if (args.sessionId === null) {
							delete next.sessionId;
						} else if (args.sessionId !== undefined) {
							next.sessionId = args.sessionId;
						}
						updated = next;
						const copy = [...list];
						copy[idx] = next;
						return copy;
					}, ctx);
					return { task: updated! };
				},

				remove: async ({ id }: { id: TaskId }, ctx: Ctx<PiRoamPrincipal>) => {
					let removed = false;
					await tasks.update((list) => {
						const next = list.filter((item) => item.id !== id);
						removed = next.length !== list.length;
						return next;
					}, ctx);
					return { removed };
				},

				delegate: async ({ id, prompt, requestId }: DelegateArgs, ctx: Ctx<PiRoamPrincipal>) => {
					const principal = ctx.principal;
					if (principal?.kind !== "person") {
						throw forbidden("monk3yd.tasks: only a person can delegate a task", {
							message: messages.message("onlyPersonDelegates"),
						});
					}

					const currentList = await until(tasks.value, () => true, ctx);
					const task = currentList.find((item) => item.id === id);
					if (task === undefined) throw taskNotFound(id);

					const answers = await until(given, () => true, ctx);
					const listName = Object.hasOwn(answers, thing) ? answers[thing]!.name : "Task list";
					const placeKind = await until(place, () => true, ctx);

					let session: SessionId;
					if (placeKind === SessionWorkspace.name) {
						session = sessionOf(workspace);
						await assertCanSend(session, principal, ctx);
					} else {
						const created = await runtime.value.host.root(async (root) => {
							const thingsRef = await root.get(Things, {});
							return makeWorkspace(
								thingsRef,
								SessionWorkspace,
								{
									workspace,
									name: task.title.slice(0, 120),
									input: {},
									by: { kind: "person", person: principal.person },
								},
								root,
							);
						}, ctx);
						session = sessionOf(created.workspace);
					}

					const text = formatDelegationPrompt({ listId: thing, listName, task, prompt });

					await runtime.value.host.root(
						async (root) =>
							(await root.get(SessionControl, { session })).send(
								{
									text,
									author: { kind: "person", person: principal.person, name: principal.name },
									requestId: `${thing}:${requestId}`,
									whenBusy: "followUp",
								},
								root,
							),
						ctx,
					);

					let updated: Task | undefined;
					await tasks.update((list) => {
						const idx = list.findIndex((item) => item.id === id);
						if (idx === -1) throw taskNotFound(id);
						const prev = list[idx]!;
						const next: Task = {
							...prev,
							status: "in_progress",
							sessionId: session,
							updatedAt: Date.now() as EpochMs,
						};
						updated = next;
						const copy = [...list];
						copy[idx] = next;
						return copy;
					}, ctx);

					return { task: updated!, session };
				},
			};
			listHandles.set(thing, { tasks, delegate: impl.delegate });
			return impl;
		},
	});
});

function createTask(input: TaskInput, now: EpochMs): Task {
	const task: Task = {
		id: uuidv7() as TaskId,
		title: input.title.trim(),
		status: "todo",
		createdAt: now,
		updatedAt: now,
	};
	const notes = input.notes?.trim();
	if (notes) task.notes = notes;
	const assignee = input.assignee?.trim();
	if (assignee) task.assignee = assignee;
	return task;
}

function taskNotFound(id: TaskId) {
	return invalid("args", `monk3yd.tasks: task ${id} not found`, {
		message: messages.message("taskNotFound"),
	});
}

async function assertCanSend(
	session: SessionId,
	principal: Extract<PiRoamPrincipal, { kind: "person" }>,
	ctx: Ctx<PiRoamPrincipal>,
): Promise<void> {
	const access = await ctx.get(SessionAccess, { session, callerKey: callerKey(principal) });
	try {
		const answer = await until(access.answer, (now) => now !== undefined, ctx);
		if (answer?.ticks.includes("send") !== true) {
			throw forbidden("monk3yd.tasks: caller may not send to this session", {
				message: messages.message("mayNotSend"),
			});
		}
	} finally {
		access.release();
	}
}

function formatDelegationPrompt({
	listId,
	listName,
	task,
	prompt,
}: {
	listId: string;
	listName: string;
	task: Task;
	prompt?: string;
}): string {
	const lines = [
		`Please take on this task from "${listName}" (list: \`${listId}\`, task: \`${task.id}\`):`,
		"",
		`**${task.title}**`,
	];
	if (task.notes) {
		lines.push("", task.notes);
	}
	if (prompt?.trim()) {
		lines.push("", `Additional instructions: ${prompt.trim()}`);
	}
	lines.push(
		"",
		`When you finish (or if you need to update notes/status), call \`monk3yd__tasks__list__update\` with \`{ list: "${listId}", id: "${task.id}", status: "done" }\`.`,
	);
	return lines.join("\n");
}
