// The task list kind on the server: stores each list's tasks in a `thingValue` (persisted, versioned, and retired with
// the list), serves CRUD methods with `sourceRef` dedupe, discovers local jj/git repos, manages colocated sibling `jj`
// workspaces safely, and delegates tasks to either the current session or a newly created session.

import { existsSync } from "node:fs";
import { join } from "node:path";
import {
	arr,
	type Ctx,
	callerKeyOf,
	constant,
	defineFacet,
	type EpochMs,
	forbidden,
	invalid,
	PI_WORKSPACE,
	type PiRoamPrincipal,
	type SessionId,
	sessionOf,
	until,
	uuidv7,
} from "@earendil-works/pi-roam/v1";
import { type MachineId, Machines } from "@earendil-works/pi-roam/v1/environments";
import {
	callerKey,
	Gives,
	makeWorkspace,
	ServerRuntime,
	SessionAccess,
	serveSelections,
	Things,
	thingServer,
	WorkspaceKindOf,
} from "@earendil-works/pi-roam/v1/server";
import { SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	AllTaskLists,
	type ApproveMergeArgs,
	type DelegateArgs,
	Task,
	type TaskId,
	type TaskInput,
	TaskListKind,
	type TaskUpdate,
} from "./contract.ts";
import { cleanupJjWorkspace, createJjWorkspace, defaultReposRoot, discoverRepos } from "./jj-workspace.ts";
import { formatMergeOrderPrompt } from "./merge-signal.ts";
import { messages } from "./messages.ts";
import { tasksPlugin } from "./plugin.ts";

/** Each task list's ordered array of tasks: empty until tasks are added.
 * v2 adds optional `completedAt` (lossless migration from v1). */
const TasksValue = tasksPlugin.thingValue(TaskListKind, "tasks", {
	version: 2,
	schema: arr(Task),
	empty: [],
	migrate: (old, from) => {
		if (from === 1 && Array.isArray(old)) {
			return old as Task[];
		}
		return [];
	},
});

const COORDINATOR_BRIDGE = Symbol.for("badlogic.coordinator.bridge");

type CoordinatorBridge = {
	dispatchThread?: (
		args: { coordinator?: string; title: string; brief: string; words?: string; folder?: string },
		ctx: Ctx<PiRoamPrincipal>,
	) => Promise<{ ok: boolean; coordinator?: string; thread?: SessionId; error?: string }>;
};

function getCoordinatorBridge(): CoordinatorBridge | undefined {
	return (globalThis as Record<symbol, unknown>)[COORDINATOR_BRIDGE] as CoordinatorBridge | undefined;
}

function hasCoordinatorBridge(): boolean {
	return typeof getCoordinatorBridge()?.dispatchThread === "function";
}

async function resolveThisDeviceMachineId(ctx: Ctx<PiRoamPrincipal>): Promise<MachineId | null> {
	try {
		const mRef = await ctx.get(Machines, { workspace: PI_WORKSPACE });
		const watch = await mRef.machines.watch(ctx);
		await watch.stop();
		const rows = watch.value.rows;
		const local = rows.find((row) => row.status === "ready" && /this device/i.test(row.name));
		if (local) return local.machine;
		const ready = rows.find((row) => row.status === "ready");
		return ready?.machine ?? null;
	} catch {
		return null;
	}
}

export default defineFacet((host) => {
	serveSelections(host, [AllTaskLists]);

	const listHandles = new Map<
		string,
		{
			tasks: ReturnType<typeof TasksValue.at>;
			delegate: (
				args: { id: TaskId; prompt?: string; useJjWorkspace?: boolean; requestId: string },
				ctx: Ctx<PiRoamPrincipal>,
			) => Promise<{ task: Task; session: SessionId }>;
		}
	>();

	// Optional decoupled bridge for sibling plugins (e.g. scheduler Watchlist / Reports queues)
	// with zero hard dependency between plugins.
	(globalThis as Record<symbol, unknown>)[Symbol.for("monk3yd.tasks.bridge")] = {
		async addIdempotent(
			args: {
				listWorkspace: string;
				listThing: string;
				title: string;
				notes: string;
				marker?: string;
				sourceRef?: string;
				source?: Task["source"];
				priority?: Task["priority"];
				targetRepo?: string;
				useJjWorkspace?: boolean;
			},
			ctx: Ctx<PiRoamPrincipal>,
		): Promise<{ ok: boolean; duplicate?: boolean; task?: Task; error?: string }> {
			const handle = listHandles.get(args.listThing);
			if (!handle) return { ok: false, error: "Task list is not active yet — open Tasks once and retry." };
			try {
				let foundDup: Task | undefined;
				let createdTask: Task | undefined;
				const dedupeRef = args.sourceRef?.trim() || undefined;
				await handle.tasks.update((list) => {
					const dup = list.find(
						(t) =>
							t.status !== "abandoned" &&
							((dedupeRef && t.sourceRef === dedupeRef) ||
								(args.marker && (t.notes ?? "").includes(args.marker))),
					);
					if (dup) {
						foundDup = dup;
						return list;
					}
					const created = createTask(
						{
							title: args.title,
							notes: args.notes,
							...(args.source ? { source: args.source } : {}),
							...(dedupeRef ? { sourceRef: dedupeRef } : {}),
							...(args.priority ? { priority: args.priority } : {}),
							...(args.targetRepo ? { targetRepo: args.targetRepo } : {}),
							...(args.useJjWorkspace !== undefined ? { useJjWorkspace: args.useJjWorkspace } : {}),
						},
						Date.now() as EpochMs,
					);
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
			args: { listWorkspace: string; listThing: string; taskId: string; prompt?: string; useJjWorkspace?: boolean },
			ctx: Ctx<PiRoamPrincipal>,
		): Promise<{ ok: boolean; sessionId?: string; error?: string }> {
			const handle = listHandles.get(args.listThing);
			if (!handle) return { ok: false, error: "Task list is not active yet." };
			try {
				const res = await handle.delegate(
					{
						id: args.taskId as TaskId,
						...(args.prompt?.trim() ? { prompt: args.prompt.trim().slice(0, 2000) } : {}),
						...(args.useJjWorkspace !== undefined ? { useJjWorkspace: args.useJjWorkspace } : {}),
						requestId: `routine-task:${args.taskId}`,
					},
					ctx,
				);
				return { ok: true, sessionId: res.session };
			} catch (err) {
				return { ok: false, error: err instanceof Error ? err.message : String(err) };
			}
		},
		async addToDefaultList(
			args: {
				title: string;
				notes: string;
				marker?: string;
				sourceRef?: string;
				source?: Task["source"];
				priority?: Task["priority"];
				targetRepo?: string;
				useJjWorkspace?: boolean;
			},
			ctx: Ctx<PiRoamPrincipal>,
		): Promise<{ ok: boolean; duplicate?: boolean; task?: Task; error?: string }> {
			const first = listHandles.entries().next();
			if (first.done) {
				return { ok: false, error: "Open Tasks once (+ → Tasks), then retry." };
			}
			const [listThing, handle] = first.value;
			try {
				let foundDup: Task | undefined;
				let createdTask: Task | undefined;
				const dedupeRef = args.sourceRef?.trim() || undefined;
				await handle.tasks.update((list) => {
					const dup = list.find(
						(t) =>
							t.status !== "abandoned" &&
							((dedupeRef && t.sourceRef === dedupeRef) ||
								(args.marker && (t.notes ?? "").includes(args.marker))),
					);
					if (dup) {
						foundDup = dup;
						return list;
					}
					const created = createTask(
						{
							title: args.title,
							notes: args.notes,
							...(args.source ? { source: args.source } : {}),
							...(dedupeRef ? { sourceRef: dedupeRef } : {}),
							...(args.priority ? { priority: args.priority } : {}),
							...(args.targetRepo ? { targetRepo: args.targetRepo } : {}),
							...(args.useJjWorkspace !== undefined ? { useJjWorkspace: args.useJjWorkspace } : {}),
						},
						Date.now() as EpochMs,
					);
					createdTask = created;
					return [...list, created];
				}, ctx);
				if (foundDup) return { ok: true, duplicate: true, task: foundDup };
				return { ok: true, duplicate: false, task: createdTask };
			} catch (err) {
				return { ok: false, error: `${listThing}: ${err instanceof Error ? err.message : String(err)}` };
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
			const reposValue = constant(discoverRepos(defaultReposRoot()));

			async function ensureTaskJjWorkspace(
				task: Task,
				shouldUseJj: boolean,
				ctx: Ctx<PiRoamPrincipal>,
			): Promise<{ wsName?: string; wsPath?: string; workFolder: string }> {
				let wsName = task.jjWorkspaceName;
				let wsPath = task.jjWorkspacePath;
				let workFolder = task.targetRepo?.trim() || "";
				if (wsPath && existsSync(wsPath)) {
					workFolder = wsPath;
				} else if (workFolder && shouldUseJj && existsSync(join(workFolder, ".jj"))) {
					const createdWs = createJjWorkspace(workFolder, task.id, task.title);
					wsName = createdWs.name;
					wsPath = createdWs.path;
					workFolder = createdWs.path;
					await tasks.update((list) => {
						const idx = list.findIndex((item) => item.id === task.id);
						if (idx === -1) throw taskNotFound(task.id);
						const prev = list[idx]!;
						if (prev.jjWorkspaceName === wsName && prev.jjWorkspacePath === wsPath) return list;
						const next: Task = {
							...prev,
							jjWorkspaceName: wsName!,
							jjWorkspacePath: wsPath!,
							updatedAt: Date.now() as EpochMs,
						};
						const copy = [...list];
						copy[idx] = next;
						return copy;
					}, ctx);
				}
				return {
					...(wsName ? { wsName } : {}),
					...(wsPath ? { wsPath } : {}),
					workFolder,
				};
			}

			const impl = {
				tasks: () => tasks.value,
				repos: () => reposValue,
				inSession: () => self.derive([place], ([kind]) => kind === SessionWorkspace.name),
				coordinatorAvailable: () => constant(hasCoordinatorBridge()),

				add: async (args: TaskInput, ctx: Ctx<PiRoamPrincipal>) => {
					const now = Date.now() as EpochMs;
					const cleanRef = args.sourceRef?.trim() || undefined;
					let created: Task | undefined;
					let duplicate = false;
					await tasks.update((list) => {
						if (cleanRef) {
							const existing = list.find((t) => t.sourceRef === cleanRef && t.status !== "abandoned");
							if (existing) {
								created = existing;
								duplicate = true;
								return list;
							}
						}
						created = createTask(args, now);
						return [...list, created];
					}, ctx);
					return { task: created!, ...(duplicate ? { duplicate: true } : {}) };
				},

				update: async (args: TaskUpdate, ctx: Ctx<PiRoamPrincipal>) => {
					let updated: Task | undefined;
					await tasks.update((list) => {
						const idx = list.findIndex((item) => item.id === args.id);
						if (idx === -1) throw taskNotFound(args.id);
						const prev = list[idx]!;
						const now = Date.now() as EpochMs;
						const nextStatus = args.status ?? prev.status;
						const next: Task = {
							...prev,
							...(args.title !== undefined ? { title: args.title.trim() || prev.title } : {}),
							...(args.status !== undefined ? { status: args.status } : {}),
							...(args.useJjWorkspace !== undefined ? { useJjWorkspace: args.useJjWorkspace } : {}),
							updatedAt: now,
						};
						if (nextStatus === "done") {
							if (prev.status !== "done") next.completedAt = now;
						} else {
							delete next.completedAt;
						}
						setOrDelete(next, "notes", args.notes);
						setOrDelete(next, "assignee", args.assignee);
						setOrDelete(next, "sourceRef", args.sourceRef);
						setOrDelete(next, "targetRepo", args.targetRepo);
						setOrDelete(next, "jjWorkspaceName", args.jjWorkspaceName);
						setOrDelete(next, "jjWorkspacePath", args.jjWorkspacePath);
						if (args.priority === null) delete next.priority;
						else if (args.priority !== undefined) next.priority = args.priority;
						if (args.source === null) delete next.source;
						else if (args.source !== undefined) next.source = args.source;
						if (args.sessionId === null) delete next.sessionId;
						else if (args.sessionId !== undefined) next.sessionId = args.sessionId;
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

				delegate: async ({ id, prompt, useJjWorkspace, requestId }: DelegateArgs, ctx: Ctx<PiRoamPrincipal>) => {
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
					let wsName = task.jjWorkspaceName;
					let wsPath = task.jjWorkspacePath;

					if (placeKind === SessionWorkspace.name) {
						session = sessionOf(workspace);
						await assertCanSend(session, principal, ctx);
					} else {
						const shouldUseJj = useJjWorkspace ?? task.useJjWorkspace ?? false;
						const ensured = await ensureTaskJjWorkspace(task, shouldUseJj, ctx);
						wsName = ensured.wsName;
						wsPath = ensured.wsPath;
						const workFolder = ensured.workFolder;

						const created = await runtime.value.host.root(async (root) => {
							const machine = workFolder ? await resolveThisDeviceMachineId(root as Ctx<PiRoamPrincipal>) : null;
							const thingsRef = await root.get(Things, {});
							return makeWorkspace(
								thingsRef,
								SessionWorkspace,
								{
									workspace,
									name: task.title.slice(0, 120),
									input: {
										shared: true,
										...(workFolder && machine
											? { location: { kind: "folder" as const, location: { machine, folder: workFolder } } }
											: {}),
									},
									by: { kind: "person", person: principal.person },
								},
								root,
							);
						}, ctx);
						session = sessionOf(created.workspace);
					}

					const effectiveTask: Task = {
						...task,
						...(wsName ? { jjWorkspaceName: wsName } : {}),
						...(wsPath ? { jjWorkspacePath: wsPath } : {}),
					};
					const text = formatDelegationPrompt({ listId: thing, listName, task: effectiveTask, prompt });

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
							...(wsName ? { jjWorkspaceName: wsName } : {}),
							...(wsPath ? { jjWorkspacePath: wsPath } : {}),
							updatedAt: Date.now() as EpochMs,
						};
						delete next.completedAt;
						updated = next;
						const copy = [...list];
						copy[idx] = next;
						return copy;
					}, ctx);

					return { task: updated!, session };
				},

				dispatchToCoordinator: async (
					{ id, coordinator, useJjWorkspace }: { id: TaskId; coordinator?: string; useJjWorkspace?: boolean },
					ctx: Ctx<PiRoamPrincipal>,
				) => {
					const principal = ctx.principal;
					if (principal?.kind !== "person") {
						throw forbidden("monk3yd.tasks: only a person can dispatch a task", {
							message: messages.message("onlyPersonDelegates"),
						});
					}
					const bridge = getCoordinatorBridge();
					if (!bridge?.dispatchThread) {
						throw invalid("args", "badlogic.coordinator is not loaded");
					}

					const currentList = await until(tasks.value, () => true, ctx);
					const task = currentList.find((item) => item.id === id);
					if (task === undefined) throw taskNotFound(id);

					const answers = await until(given, () => true, ctx);
					const listName = Object.hasOwn(answers, thing) ? answers[thing]!.name : "Task list";

					const shouldUseJj = useJjWorkspace ?? task.useJjWorkspace ?? false;
					const { wsName, wsPath, workFolder } = await ensureTaskJjWorkspace(task, shouldUseJj, ctx);

					const effectiveTask: Task = {
						...task,
						...(wsName ? { jjWorkspaceName: wsName } : {}),
						...(wsPath ? { jjWorkspacePath: wsPath } : {}),
					};
					const brief = formatDelegationPrompt({ listId: thing, listName, task: effectiveTask });
					const res = await bridge.dispatchThread(
						{
							...(coordinator ? { coordinator } : {}),
							title: task.title.slice(0, 180),
							brief,
							...(task.notes ? { words: task.notes } : {}),
							...(workFolder ? { folder: workFolder } : {}),
						},
						ctx,
					);
					if (!res.ok || !res.thread || !res.coordinator) {
						throw invalid("args", res.error ?? "Coordinator refused dispatch");
					}

					let updated: Task | undefined;
					await tasks.update((list) => {
						const idx = list.findIndex((item) => item.id === id);
						if (idx === -1) throw taskNotFound(id);
						const prev = list[idx]!;
						const next: Task = {
							...prev,
							status: "in_progress",
							sessionId: res.thread!,
							...(wsName ? { jjWorkspaceName: wsName } : {}),
							...(wsPath ? { jjWorkspacePath: wsPath } : {}),
							updatedAt: Date.now() as EpochMs,
						};
						delete next.completedAt;
						updated = next;
						const copy = [...list];
						copy[idx] = next;
						return copy;
					}, ctx);

					return { task: updated!, coordinator: res.coordinator, thread: res.thread };
				},

				cleanupWorkspace: async ({ id }: { id: TaskId }, ctx: Ctx<PiRoamPrincipal>) => {
					const currentList = await until(tasks.value, () => true, ctx);
					const task = currentList.find((item) => item.id === id);
					if (task === undefined) throw taskNotFound(id);
					if (!task.jjWorkspaceName || !task.jjWorkspacePath || !task.targetRepo) {
						return { task, removedPath: null };
					}
					const { removedPath } = cleanupJjWorkspace(task.targetRepo, task.jjWorkspaceName, task.jjWorkspacePath);
					let updated: Task | undefined;
					await tasks.update((list) => {
						const idx = list.findIndex((item) => item.id === id);
						if (idx === -1) throw taskNotFound(id);
						const next: Task = { ...list[idx]!, updatedAt: Date.now() as EpochMs };
						delete next.jjWorkspaceName;
						delete next.jjWorkspacePath;
						updated = next;
						const copy = [...list];
						copy[idx] = next;
						return copy;
					}, ctx);
					return { task: updated!, removedPath };
				},

				approveAndMerge: async ({ id, requestId }: ApproveMergeArgs, ctx: Ctx<PiRoamPrincipal>) => {
					const principal = ctx.principal;
					if (principal?.kind !== "person") {
						throw forbidden("monk3yd.tasks: only a person can order a PR approval and merge", {
							message: messages.message("onlyPersonDelegates"),
						});
					}

					const currentList = await until(tasks.value, () => true, ctx);
					const task = currentList.find((item) => item.id === id);
					if (task === undefined) throw taskNotFound(id);
					if (task.status !== "review") {
						throw invalid("args", "monk3yd.tasks: approveAndMerge requires task status 'review'", {
							message: messages.message("approveMergeOnlyReview"),
						});
					}
					if (!task.sessionId) {
						throw invalid("args", "monk3yd.tasks: approveAndMerge requires a linked sessionId", {
							message: messages.message("approveMergeNeedsSession"),
						});
					}

					const session = task.sessionId;
					await assertCanSend(session, principal, ctx);

					const answers = await until(given, () => true, ctx);
					const listName = Object.hasOwn(answers, thing) ? answers[thing]!.name : "Task list";
					const text = formatMergeOrderPrompt({ listId: thing, listName, task });

					try {
						await runtime.value.host.root(
							async (root) =>
								(await root.get(SessionControl, { session })).send(
									{
										text,
										author: { kind: "person", person: principal.person, name: principal.name },
										requestId: `${thing}:merge:${requestId}`,
										whenBusy: "followUp",
									},
									root,
								),
							ctx,
						);
					} catch (err) {
						const why = err instanceof Error ? err.message : String(err);
						throw invalid("args", `monk3yd.tasks: could not send merge order to session ${session}: ${why}`, {
							message: messages.message("approveMergeFailed", why),
						});
					}

					return { task, session };
				},
			};
			listHandles.set(thing, { tasks, delegate: impl.delegate });
			return impl;
		},
	});
});

function setOrDelete<
	K extends "notes" | "assignee" | "sourceRef" | "targetRepo" | "jjWorkspaceName" | "jjWorkspacePath",
>(target: Task, key: K, value: string | null | undefined): void {
	if (value === null) {
		delete target[key];
	} else if (value !== undefined) {
		const trimmed = value.trim();
		if (trimmed.length > 0) target[key] = trimmed;
		else delete target[key];
	}
}

function createTask(input: TaskInput, now: EpochMs): Task {
	const targetRepo = input.targetRepo?.trim();
	const repoHasJj = targetRepo ? existsSync(join(targetRepo, ".jj")) : false;
	const status = input.status ?? "todo";
	const task: Task = {
		id: uuidv7() as TaskId,
		title: input.title.trim(),
		status,
		createdAt: now,
		updatedAt: now,
		...(status === "done" ? { completedAt: now } : {}),
	};
	const notes = input.notes?.trim();
	if (notes) task.notes = notes;
	const assignee = input.assignee?.trim();
	if (assignee) task.assignee = assignee;
	if (input.priority) task.priority = input.priority;
	if (input.source) task.source = input.source;
	const sourceRef = input.sourceRef?.trim();
	if (sourceRef) task.sourceRef = sourceRef;
	if (targetRepo) {
		task.targetRepo = targetRepo;
		task.useJjWorkspace = input.useJjWorkspace ?? repoHasJj;
	} else if (input.useJjWorkspace !== undefined) {
		task.useJjWorkspace = input.useJjWorkspace;
	}
	const jjWorkspaceName = input.jjWorkspaceName?.trim();
	if (jjWorkspaceName) task.jjWorkspaceName = jjWorkspaceName;
	const jjWorkspacePath = input.jjWorkspacePath?.trim();
	if (jjWorkspacePath) task.jjWorkspacePath = jjWorkspacePath;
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
	if (task.targetRepo) lines.push(`Target repo: \`${task.targetRepo}\``);
	if (task.jjWorkspacePath && task.jjWorkspaceName) {
		lines.push(`Isolated jj workspace: \`${task.jjWorkspacePath}\` (name: \`${task.jjWorkspaceName}\`)`);
	}
	if (task.notes) {
		lines.push("", task.notes);
	}
	if (prompt?.trim()) {
		lines.push("", `Additional instructions: ${prompt.trim()}`);
	}
	lines.push(
		"",
		"Workflow rules:",
		`- When ready for human review, call \`monk3yd__tasks__list__update\` with \`{ list: "${listId}", id: "${task.id}", status: "review" }\` (do NOT mark it \`done\` yourself).`,
		`- If blocked, call \`monk3yd__tasks__list__update\` with \`{ list: "${listId}", id: "${task.id}", status: "blocked", notes: "<what you need>" }\`.`,
		...(task.jjWorkspaceName
			? [
					"- This checkout is a colocated jj workspace. Always pass `--no-pager` to jj commands and never run `git worktree`.",
				]
			: []),
	);
	return lines.join("\n");
}
