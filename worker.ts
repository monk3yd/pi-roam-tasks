// The tasks plugin on a session's worker: agent tools for reading and managing task lists (`make`, `read`, `add`,
// `update`, `remove`) and mention expansion (`@Task list`).

import {
	agentTool,
	arr,
	bool,
	type Ctx,
	defineFacet,
	nul,
	obj,
	opt,
	type PiRoamPrincipal,
	type Reference,
	SessionId,
	str,
	union,
	until,
	Workspace,
	WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { chord } from "@earendil-works/pi-roam/v1/worker";
import {
	answered,
	defineTool,
	getThingWith,
	MAKER_NOTE,
	makeAsAgents,
	type SessionObjects,
	thingTools,
	WORKSPACE_FROM,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { type Budget, thingMention } from "@earendil-works/pi-roam/v1/worker/mentions";
import {
	ASSIGNEE_MAX,
	JJ_WORKSPACE_NAME_MAX,
	MAKE_TASKS_MAX,
	NOTES_MAX,
	REF_MAX,
	Task,
	TaskId,
	TaskInput,
	TaskListId,
	TaskListKind,
	TaskPriority,
	TaskSource,
	TaskStatus,
	TITLE_MAX,
} from "./contract.ts";

const OPEN = agentTool(Workspace.name, "open");
const LIST_FROM = `\`list\` from ${agentTool(Workspace.name, "things")} or a make's answer`;
const ENCODER = new TextEncoder();

export default defineFacet((_host, self) => {
	thingTools(self, TaskListKind, {
		description: "Task lists: simple TODO lists shared with people to track work and delegate tasks to agents.",
		instructions: INSTRUCTIONS,
		tools: ({ here }) => [make(here), read(), add(), update(), remove()],
	});
	thingMention(self, TaskListKind, { expand: expandTaskList });
});

const INSTRUCTIONS = [
	"A task list holds Kanban cards with status `todo` (Backlog), `in_progress` (Working), `review`, `blocked`, `done`, or `abandoned`, plus optional `notes`, `priority`, `source`, `sourceRef`, `targetRepo`, `useJjWorkspace`, `jjWorkspaceName`, `jjWorkspacePath`, `assignee`, and `sessionId`.",
	`Make a list with make, then show it beside the conversation with ${OPEN}({ thing: list }).`,
	"When a person delegates a task to you, move it to `review` (not `done` directly) when finished, or `blocked` with a short note when you need a decision.",
	"To delegate tasks yourself, spawn subagents (`pi__subagents__tools`) or message another session (`pi__sessions__session` / `pi__agent_to_agent__messages`) and record the `assignee` or `sessionId` on the task with `update`.",
].join("\n");

async function expandTaskList(
	list: Reference<typeof TaskListKind.contract>,
	budget: Budget,
	ctx: Ctx<PiRoamPrincipal>,
) {
	const readable = withTicks(list, "read");
	if (readable === undefined) return { kind: "unavailable" } as const;
	const tasks = await until(readable.tasks, () => true, ctx);
	if (tasks.length === 0) {
		return { kind: "expanded", content: [{ type: "text" as const, text: "Tasks now: (empty)" }] } as const;
	}
	const head = `Tasks now (${tasks.length}):`;
	const lines = tasks.map((t) => {
		const mark = t.status === "done" ? "[x]" : t.status === "in_progress" ? "[~]" : "[ ]";
		const assignee = t.assignee ? ` (@${t.assignee})` : "";
		return `- ${mark} ${t.title}${assignee} (id: ${t.id})`;
	});
	const kept: string[] = [];
	let bytes = ENCODER.encode(head).length;
	for (const line of lines) {
		bytes += ENCODER.encode(line).length + 1;
		if (bytes > budget.bytes || kept.length === budget.lines - 1) break;
		kept.push(line);
	}
	const content = [{ type: "text" as const, text: `${head}\n${kept.join("\n")}` }];
	if (kept.length === lines.length) return { kind: "expanded", content } as const;
	const cut = `${lines.length - kept.length} more tasks; ${agentTool(TaskListKind.name, "read")} gives the whole list`;
	return { kind: "expanded", content, cut } as const;
}

function make(here: SessionObjects["here"]) {
	return defineTool({
		name: "make",
		description:
			`Makes a task list in your session, or in a place (${WORKSPACE_FROM}), optionally seeded with \`tasks\`. ` +
			`Answers \`{ list }\`. Next, call ${OPEN}({ thing: list }) to show it to the person. ${MAKER_NOTE}`,
		parameters: obj({
			workspace: opt(WorkspaceId),
			name: str({ min: 1, max: 200 }),
			tasks: opt(arr(TaskInput, { max: MAKE_TASKS_MAX })),
		}),
		structuredOutputSchema: obj({ list: TaskListId }),
		execute: async ({ workspace, name, ...input }, _api, context) => {
			const list = await chord((ctx) => makeAsAgents(here, workspace, TaskListKind, { name, input }, ctx), context);
			return answered({ list });
		},
	});
}

function read() {
	return defineTool({
		name: "read",
		description: `Reads the tasks in a task list (${LIST_FROM}), optionally filtered by \`status\`. Answers \`{ tasks }\`.`,
		parameters: obj({
			list: TaskListId,
			status: opt(TaskStatus),
		}),
		structuredOutputSchema: obj({ tasks: arr(Task) }),
		execute: async ({ list, status }, _api, context) => {
			const tasks = await chord(async (ctx) => {
				const ref = await getThingWith(TaskListKind, list, "read", ctx);
				const all = await until(ref.tasks, () => true, ctx);
				return status === undefined ? all : all.filter((t) => t.status === status);
			}, context);
			return answered({ tasks });
		},
	});
}

function add() {
	return defineTool({
		name: "add",
		description:
			`Adds a task to a task list (${LIST_FROM}). Supports optional \`notes\`, \`assignee\`, \`status\` (default \`todo\`), ` +
			"`priority`, `source`, `sourceRef`, `targetRepo`, `useJjWorkspace`, `jjWorkspaceName`, and `jjWorkspacePath`. Answers `{ task }`.",
		parameters: obj({
			list: TaskListId,
			title: str({ min: 1, max: TITLE_MAX }),
			notes: opt(str({ max: NOTES_MAX })),
			assignee: opt(str({ max: ASSIGNEE_MAX })),
			status: opt(TaskStatus),
			priority: opt(TaskPriority),
			source: opt(TaskSource),
			sourceRef: opt(str({ max: REF_MAX })),
			targetRepo: opt(str({ max: REF_MAX })),
			useJjWorkspace: opt(bool()),
			jjWorkspaceName: opt(str({ max: JJ_WORKSPACE_NAME_MAX })),
			jjWorkspacePath: opt(str({ max: REF_MAX })),
		}),
		structuredOutputSchema: obj({ task: Task }),
		execute: async ({ list, ...input }, _api, context) => {
			const result = await chord(
				async (ctx) => (await getThingWith(TaskListKind, list, "write", ctx)).add(input, ctx),
				context,
			);
			return answered(result);
		},
	});
}

function update() {
	return defineTool({
		name: "update",
		description:
			`Updates a task in a task list (${LIST_FROM}): \`title\`, \`notes\` (null clears), \`status\` (` +
			"`todo` | `in_progress` | `review` | `blocked` | `done` | `abandoned`), `priority` (null clears), `source` (null clears), " +
			"`sourceRef` (null clears), `targetRepo` (null clears), `useJjWorkspace`, `jjWorkspaceName` (null clears), " +
			"`jjWorkspacePath` (null clears), `assignee` (null clears), or `sessionId` (null clears). Answers `{ task }`.",
		parameters: obj({
			list: TaskListId,
			id: TaskId,
			title: opt(str({ min: 1, max: TITLE_MAX })),
			notes: opt(union([str({ max: NOTES_MAX }), nul()])),
			status: opt(TaskStatus),
			priority: opt(union([TaskPriority, nul()])),
			source: opt(union([TaskSource, nul()])),
			sourceRef: opt(union([str({ max: REF_MAX }), nul()])),
			targetRepo: opt(union([str({ max: REF_MAX }), nul()])),
			useJjWorkspace: opt(bool()),
			jjWorkspaceName: opt(union([str({ max: JJ_WORKSPACE_NAME_MAX }), nul()])),
			jjWorkspacePath: opt(union([str({ max: REF_MAX }), nul()])),
			assignee: opt(union([str({ max: ASSIGNEE_MAX }), nul()])),
			sessionId: opt(union([SessionId, nul()])),
		}),
		structuredOutputSchema: obj({ task: Task }),
		execute: async ({ list, ...args }, _api, context) => {
			const result = await chord(
				async (ctx) => (await getThingWith(TaskListKind, list, "write", ctx)).update(args, ctx),
				context,
			);
			return answered(result);
		},
	});
}

function remove() {
	return defineTool({
		name: "remove",
		description: `Removes a task from a task list (${LIST_FROM}) by \`id\`. Answers \`{ removed }\`.`,
		parameters: obj({
			list: TaskListId,
			id: TaskId,
		}),
		structuredOutputSchema: obj({ removed: bool() }),
		execute: async ({ list, id }, _api, context) => {
			const result = await chord(
				async (ctx) => (await getThingWith(TaskListKind, list, "write", ctx)).remove({ id }, ctx),
				context,
			);
			return answered(result);
		},
	});
}
