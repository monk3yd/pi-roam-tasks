// The task list kind (`monk3yd.tasks.list`): a list of tasks people and agents track together, with one-click
// delegation to an agent session. Data only: every facet imports it.

import {
	arr,
	type Brand,
	bool,
	EpochMs,
	editor,
	type IdOf,
	method,
	nul,
	obj,
	oneOf,
	opt,
	participant,
	SessionId,
	type Static,
	str,
	union,
	viewer,
} from "@earendil-works/pi-roam/v1";
import { messages } from "./messages.ts";
import { tasksPlugin } from "./plugin.ts";

/** Maximum length of a task title. */
export const TITLE_MAX = 200;

/** Maximum length of a task's notes. */
export const NOTES_MAX = 4_000;

/** Maximum length of an assignee label. */
export const ASSIGNEE_MAX = 120;

/** Maximum number of initial tasks in a make call. */
export const MAKE_TASKS_MAX = 100;

/** A task's id within a task list. */
export type TaskId = Brand<string, "monk3yd.tasks.task">;

/** Schema for a task's id. */
export const TaskId = str<TaskId>({ min: 1, max: 120 });

/** The lifecycle status of a task. */
export const TaskStatus = oneOf("todo", "in_progress", "done");

/** The lifecycle status of a task (see `TaskStatus`). */
export type TaskStatus = Static<typeof TaskStatus>;

/** One task in a task list. */
export const Task = obj({
	id: TaskId,
	title: str({ min: 1, max: TITLE_MAX }),
	notes: opt(str({ max: NOTES_MAX })),
	status: TaskStatus,
	assignee: opt(str({ max: ASSIGNEE_MAX })),
	sessionId: opt(SessionId),
	createdAt: EpochMs,
	updatedAt: EpochMs,
});

/** One task in a task list (see `Task`). */
export type Task = Static<typeof Task>;

/** Initial task input when creating a task list or adding a task. */
export const TaskInput = obj({
	title: str({ min: 1, max: TITLE_MAX }),
	notes: opt(str({ max: NOTES_MAX })),
	assignee: opt(str({ max: ASSIGNEE_MAX })),
});

/** Initial task input (see `TaskInput`). */
export type TaskInput = Static<typeof TaskInput>;

/** Arguments for updating an existing task. */
export const TaskUpdate = obj({
	id: TaskId,
	title: opt(str({ min: 1, max: TITLE_MAX })),
	notes: opt(union([str({ max: NOTES_MAX }), nul()])),
	status: opt(TaskStatus),
	assignee: opt(union([str({ max: ASSIGNEE_MAX }), nul()])),
	sessionId: opt(union([SessionId, nul()])),
});

/** Arguments for updating an existing task (see `TaskUpdate`). */
export type TaskUpdate = Static<typeof TaskUpdate>;

/** Arguments for delegating a task to an agent session. */
export const DelegateArgs = obj({
	id: TaskId,
	prompt: opt(str({ max: 2_000 })),
	requestId: str({ min: 1, max: 200 }),
});

/** Arguments for delegating a task (see `DelegateArgs`). */
export type DelegateArgs = Static<typeof DelegateArgs>;

/** A task list's main view (`monk3yd.tasks.list`). */
export const TaskListView = tasksPlugin.view("list");

/** A task list: holds tasks and supports CRUD plus agent delegation. */
export const TaskListKind = tasksPlugin.thing("list", {
	version: 1,
	make: {
		atLeast: editor,
	},
	seed: { name: "Tasks", input: {} },
	input: obj({
		tasks: opt(arr(TaskInput, { max: MAKE_TASKS_MAX })),
	}),
	state: {
		tasks: arr(Task),
	},
	methods: {
		/** Adds a new task to the list. */
		add: method(TaskInput, obj({ task: Task })),
		/** Updates an existing task's fields or status. */
		update: method(TaskUpdate, obj({ task: Task })),
		/** Removes a task from the list by id. */
		remove: method(obj({ id: TaskId }), obj({ removed: bool() })),
		/** Delegates a task to the current session's agent, or creates a new session in this workspace and sends it there. */
		delegate: method(DelegateArgs, obj({ task: Task, session: SessionId })),
	},
	ticks: {
		read: { label: messages.message("tickRead"), gives: ["tasks"], atLeast: viewer },
		write: {
			label: messages.message("tickWrite"),
			gives: ["read", "add", "update", "remove", "delegate"],
			atLeast: participant,
		},
	},
});

/** The typed id of a `TaskListKind` thing. */
export type TaskListId = IdOf<typeof TaskListKind>;

/** Schema for a `TaskListId`. */
export const TaskListId = str<TaskListId>();
