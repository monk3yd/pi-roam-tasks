// The task list kind (`monk3yd.tasks.list`): a unified Kanban board people and agents track
// together, with Kanbanestrator-inspired stages, sourceRef dedupe, target repos, colocated
// sibling `jj` workspace isolation, and one-click delegation to agent sessions.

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
export const NOTES_MAX = 16_000;

/** Maximum length of an assignee label. */
export const ASSIGNEE_MAX = 120;

/** Maximum length of a repo path or dedupe ref. */
export const REF_MAX = 1_024;

/** Maximum length of a jj workspace name. */
export const JJ_WORKSPACE_NAME_MAX = 200;

/** Maximum number of initial tasks in a make call. */
export const MAKE_TASKS_MAX = 100;

/** A task's id within a task list. */
export type TaskId = Brand<string, "monk3yd.tasks.task">;

/** Schema for a task's id. */
export const TaskId = str<TaskId>({ min: 1, max: 120 });

/**
 * The lifecycle stage of a task. Keeps legacy `todo` / `in_progress` / `done` ids for
 * backwards compatibility while adding `review` / `blocked` / `abandoned`.
 */
export const TaskStatus = oneOf("todo", "in_progress", "review", "blocked", "done", "abandoned");
export type TaskStatus = Static<typeof TaskStatus>;

/** Task priority level. */
export const TaskPriority = oneOf("low", "medium", "high");
export type TaskPriority = Static<typeof TaskPriority>;

/** Origin of a queued task. */
export const TaskSource = oneOf("manual", "tech-watchlist", "business-watchlist", "homelab-maintainer");
export type TaskSource = Static<typeof TaskSource>;

/** Discovered local repository on the host. */
export const TaskRepo = obj({
	name: str(),
	path: str(),
	hasJj: bool(),
	hasGit: bool(),
});
export type TaskRepo = Static<typeof TaskRepo>;

/** One task in a task list. */
export const Task = obj({
	id: TaskId,
	title: str({ min: 1, max: TITLE_MAX }),
	notes: opt(str({ max: NOTES_MAX })),
	status: TaskStatus,
	priority: opt(TaskPriority),
	source: opt(TaskSource),
	sourceRef: opt(str({ max: REF_MAX })),
	targetRepo: opt(str({ max: REF_MAX })),
	useJjWorkspace: opt(bool()),
	jjWorkspaceName: opt(str({ max: JJ_WORKSPACE_NAME_MAX })),
	jjWorkspacePath: opt(str({ max: REF_MAX })),
	assignee: opt(str({ max: ASSIGNEE_MAX })),
	sessionId: opt(SessionId),
	createdAt: EpochMs,
	updatedAt: EpochMs,
	completedAt: opt(EpochMs),
});
export type Task = Static<typeof Task>;

/** Initial task input when creating a task list or adding a task. */
export const TaskInput = obj({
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
});
export type TaskInput = Static<typeof TaskInput>;

/** Arguments for updating an existing task. */
export const TaskUpdate = obj({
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
});
export type TaskUpdate = Static<typeof TaskUpdate>;

/** Arguments for delegating a task to an agent session. */
export const DelegateArgs = obj({
	id: TaskId,
	prompt: opt(str({ max: 2_000 })),
	useJjWorkspace: opt(bool()),
	requestId: str({ min: 1, max: 200 }),
});
export type DelegateArgs = Static<typeof DelegateArgs>;

/** Arguments for ordering a task's linked session/thread to approve the PR and merge. */
export const ApproveMergeArgs = obj({
	id: TaskId,
	requestId: str({ min: 1, max: 200 }),
});
export type ApproveMergeArgs = Static<typeof ApproveMergeArgs>;

/** A task list's main view (`monk3yd.tasks.list`). */
export const TaskListView = tasksPlugin.view("list");

/** The Tasks app (`monk3yd.tasks.app`): browse all task lists and open full-screen Kanban boards. */
export const TasksApp = tasksPlugin.app("app");

/** A task list: holds tasks and supports CRUD, jj workspace isolation, plus agent delegation. */
export const TaskListKind = tasksPlugin.thing("list", {
	version: 1,
	make: {
		atLeast: editor,
	},
	input: obj({
		tasks: opt(arr(TaskInput, { max: MAKE_TASKS_MAX })),
	}),
	state: {
		tasks: arr(Task),
		repos: arr(TaskRepo),
		inSession: bool(),
		coordinatorAvailable: bool(),
	},
	methods: {
		/** Adds a new task to the list (dedupes active tasks with matching `sourceRef`). */
		add: method(TaskInput, obj({ task: Task, duplicate: opt(bool()) })),
		/** Updates an existing task's fields or status. */
		update: method(TaskUpdate, obj({ task: Task })),
		/** Removes a task from the list by id. */
		remove: method(obj({ id: TaskId }), obj({ removed: bool() })),
		/** Delegates a task to the current session's agent, or creates a new session (optionally in a sibling colocated jj workspace). */
		delegate: method(DelegateArgs, obj({ task: Task, session: SessionId })),
		/** Dispatches a task as a managed thread to a Coordinator workspace via decoupled runtime bridge. */
		dispatchToCoordinator: method(
			obj({ id: TaskId, coordinator: opt(str()), useJjWorkspace: opt(bool()) }),
			obj({ task: Task, coordinator: str(), thread: SessionId }),
		),
		/** Safely forgets and deletes a clean colocated jj workspace attached to a task. */
		cleanupWorkspace: method(obj({ id: TaskId }), obj({ task: Task, removedPath: union([str(), nul()]) })),
		/** Orders the task's linked session/thread to verify CI, approve/squash-merge the PR, sync main, clean up its jj workspace, and mark the task done. */
		approveAndMerge: method(ApproveMergeArgs, obj({ task: Task, session: SessionId })),
	},
	ticks: {
		read: {
			label: messages.message("tickRead"),
			gives: ["tasks", "repos", "inSession", "coordinatorAvailable"],
			atLeast: viewer,
		},
		write: {
			label: messages.message("tickWrite"),
			gives: [
				"read",
				"add",
				"update",
				"remove",
				"delegate",
				"dispatchToCoordinator",
				"cleanupWorkspace",
				"approveAndMerge",
			],
			atLeast: participant,
		},
	},
});

/** The typed id of a `TaskListKind` thing. */
export type TaskListId = IdOf<typeof TaskListKind>;

/** Schema for a `TaskListId`. */
export const TaskListId = str<TaskListId>();

/** Every task list visible under a workspace subtree, newest first. */
export const AllTaskLists = tasksPlugin.selection("all-lists", {
	kinds: [TaskListKind],
	depth: "everything",
	sort: [{ by: "madeAt", dir: "desc" }],
});
