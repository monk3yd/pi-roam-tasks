// The tasks plugin on the page: registers the unified Kanban `TaskListKind` board with
// collapsible columns (`Backlog`, `Working`, `Review`, `Blocked`, `Done` + toggleable `Abandoned`),
// drag-and-drop, inline editing, repo/source filters, colocated `jj` workspace isolation,
// clickable session links, Coding rail button, mentions, and translations.

import { Button, Chip, IconButton, Input, Menu, Text, TextArea, Tooltip } from "@earendil-works/elanor-react";
import { defineFacet, PI_WORKSPACE, type ThingId, Translations, uuidv7 } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import {
	AddIcon,
	type AppProps,
	appView,
	CallSplitIcon,
	ChevronLeftIcon,
	ChevronRightIcon,
	type Command,
	command,
	DeleteIcon,
	EditIcon,
	ErrorLine,
	ExpandLessIcon,
	ExpandMoreIcon,
	navigate,
	SmartToyIcon,
	TaskAltIcon,
	type ThingViewProps,
	thingPage,
	useAction,
	useCommand,
	useHeld,
	useLinks,
	useMessages,
	useRegistry,
	useThings,
} from "@earendil-works/pi-roam/v1/web";
import { CodingRailRows } from "@earendil-works/pi-roam/v1/web/coding";
import { homePart } from "@earendil-works/pi-roam/v1/web/home";
import { thingMention } from "@earendil-works/pi-roam/v1/web/mentions";
import {
	type SessionPart,
	SessionParts,
	type SideCommandsProps,
	sidePart,
	useSessionSide,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { type DragEvent, type FormEvent, type KeyboardEvent, useMemo, useState } from "react";
import { TasksAppView } from "./app.tsx";
import {
	type Task,
	type TaskId,
	TaskListKind,
	TaskListView,
	type TaskPriority,
	type TaskRepo,
	type TaskSource,
	type TaskStatus,
	TasksApp,
} from "./contract.ts";
import { TasksPane, tasksPaneRoute } from "./contract.web.ts";
import { TasksTile } from "./home-tile.tsx";
import { canOfferMergeSignal, dispatchConfirmedMerge, shortSessionId } from "./merge-signal.ts";
import { messages } from "./messages.ts";
import { tasksPlugin } from "./plugin.ts";
import { resolveJjWorkspaceDiffOpener } from "./repo-diff-link.ts";
import styles from "./tasks.module.css";

export const OpenTasksPaneCommand: Command = {
	id: tasksPlugin.id("open-pane"),
	title: messages.message("commandOpenPane"),
	icon: TaskAltIcon,
};

function TasksSessionCommands({ open }: SideCommandsProps<ConversationKey | undefined>) {
	useCommand(OpenTasksPaneCommand, () => open(undefined));
	return null;
}

const TASKS_SIDE_PARTS: readonly SessionPart[] = [
	sidePart({
		token: TasksPane,
		title: messages.message("view"),
		icon: TaskAltIcon,
		component: TasksSidePane,
		route: tasksPaneRoute,
		keepMounted: true,
		opens: "menu",
		commands: TasksSessionCommands,
	}),
];

const TASKS_READ = ["tasks", "repos", "inSession", "coordinatorAvailable"] as const;
const HUB_QUERY = { kind: TaskListKind } as const;

type ColumnDef = {
	readonly status: TaskStatus;
	readonly labelKey:
		| "statusTodo"
		| "statusInProgress"
		| "statusReview"
		| "statusBlocked"
		| "statusDone"
		| "statusAbandoned";
	readonly semantic: "neutral" | "warning" | "positive" | "negative";
};

const ACTIVE_COLUMNS: readonly ColumnDef[] = [
	{ status: "todo", labelKey: "statusTodo", semantic: "neutral" },
	{ status: "in_progress", labelKey: "statusInProgress", semantic: "warning" },
	{ status: "review", labelKey: "statusReview", semantic: "warning" },
	{ status: "blocked", labelKey: "statusBlocked", semantic: "negative" },
	{ status: "done", labelKey: "statusDone", semantic: "positive" },
];

const ALL_COLUMNS: readonly ColumnDef[] = [
	...ACTIVE_COLUMNS,
	{ status: "abandoned", labelKey: "statusAbandoned", semantic: "neutral" },
];

const STATUS_ORDER: readonly TaskStatus[] = ["todo", "in_progress", "review", "blocked", "done", "abandoned"];

function repoShortName(path: string, repos: readonly TaskRepo[]): string {
	const found = repos.find((r) => r.path === path);
	if (found) return found.name;
	const parts = path.split("/").filter(Boolean);
	return parts[parts.length - 1] ?? path;
}

function sourceBadge(source: TaskSource): string {
	switch (source) {
		case "tech-watchlist":
			return "tech";
		case "business-watchlist":
			return "business";
		case "homelab-maintainer":
			return "homelab";
		default:
			return "manual";
	}
}

export default defineFacet((_host, self) => {
	thingPage(self, TaskListKind, {
		title: messages.message("kindTitle"),
		icon: TaskAltIcon,
		views: [
			{
				id: TaskListView,
				title: messages.message("view"),
				area: "main",
				component: TaskListScreen,
				read: TASKS_READ,
				keepMounted: true,
			},
		],
	});

	// Keep the seeded Tasks thing hidden from the Coding sidebar; Tasks opens per session
	// via the side-pane menu (`+ -> Tasks`) or `Cmd+K -> Open Tasks`.
	self.contribute(CodingRailRows, [
		{
			kind: TaskListKind.name,
			icon: () => <span data-tasks-dup-row="" />,
		},
	]);

	appView(self, {
		id: TasksApp,
		title: messages.message("app"),
		icon: TaskAltIcon,
		component: TasksAppEntry,
	});
	homePart(self, { slot: "tile", part: tasksPlugin.id("tile"), component: TasksTile });

	thingMention(self, TaskListKind, { title: messages.message("kindTitle"), icon: TaskAltIcon });
	self.contribute(SessionParts, TASKS_SIDE_PARTS);
	command(self, OpenTasksPaneCommand);
	self.contribute(Translations, messages.translations);
});

function TasksAppEntry(props: AppProps) {
	return <TasksAppView {...props} renderBoard={(held) => <TaskListBoard held={held} />} />;
}

function TasksSidePane() {
	const lists = useThings(PI_WORKSPACE, HUB_QUERY);
	const list = lists.kind === "ready" ? lists.rows[0] : undefined;
	if (lists.kind === "loading") return <Text className={styles.columnEmpty}>Loading tasks…</Text>;
	if (lists.kind === "failed") return <ErrorLine text={lists.error} />;
	if (!list) return <Text className={styles.columnEmpty}>No Tasks board found.</Text>;
	return <TasksSidePaneHeld thing={list.thing} />;
}

function TasksSidePaneHeld({ thing }: { readonly thing: ThingId }) {
	const hold = useHeld(TaskListKind.contract, { workspace: PI_WORKSPACE, thing }, TASKS_READ);
	if (hold.kind === "loading") return <Text className={styles.columnEmpty}>Loading tasks…</Text>;
	if (hold.kind === "unavailable")
		return <Text className={styles.columnEmpty}>{hold.why ?? "Tasks unavailable."}</Text>;
	if (hold.kind === "failed") return <ErrorLine text={hold.error} />;
	return <TaskListBoard held={hold.held} />;
}

function TaskListScreen({ held }: ThingViewProps<typeof TaskListKind, typeof TASKS_READ>) {
	return <TaskListBoard held={held} />;
}

function TaskListBoard({ held }: { readonly held: ThingViewProps<typeof TaskListKind, typeof TASKS_READ>["held"] }) {
	const { tasks, repos, inSession, coordinatorAvailable } = held.data;
	const write = held.can.write;
	const action = useAction(held);
	const links = useLinks();
	const side = useSessionSide();
	const sessionParts = useRegistry(SessionParts);
	const { t } = useMessages(messages);

	const [title, setTitle] = useState("");
	const [notes, setNotes] = useState("");
	const [showNotes, setShowNotes] = useState(false);
	const [newPriority, setNewPriority] = useState<TaskPriority>("medium");
	const [newRepo, setNewRepo] = useState("");
	const [newUseJj, setNewUseJj] = useState(false);

	const [search, setSearch] = useState("");
	const [repoFilter, setRepoFilter] = useState("all");
	const [sourceFilter, setSourceFilter] = useState<"all" | TaskSource>("all");
	const [showAbandoned, setShowAbandoned] = useState(false);

	const [delegatingId, setDelegatingId] = useState<string | null>(null);
	const [mergeConfirmId, setMergeConfirmId] = useState<string | null>(null);
	const [mergingId, setMergingId] = useState<string | null>(null);
	const [mergeSentIds, setMergeSentIds] = useState<ReadonlySet<string>>(() => new Set());
	const [editingId, setEditingId] = useState<string | null>(null);
	const [editTitle, setEditTitle] = useState("");
	const [editNotes, setEditNotes] = useState("");
	const [editStatus, setEditStatus] = useState<TaskStatus>("todo");
	const [editPriority, setEditPriority] = useState<TaskPriority>("medium");
	const [editRepo, setEditRepo] = useState("");
	const [editUseJj, setEditUseJj] = useState(false);
	const [editAssignee, setEditAssignee] = useState("");
	const [draggingId, setDraggingId] = useState<TaskId | null>(null);
	const [dropColumn, setDropColumn] = useState<TaskStatus | null>(null);
	const [expandedNotes, setExpandedNotes] = useState<ReadonlySet<string>>(() => new Set());
	const [collapsedColumns, setCollapsedColumns] = useState<ReadonlySet<TaskStatus>>(() => new Set());

	function toggleNotes(taskId: string) {
		setExpandedNotes((prev) => {
			const next = new Set(prev);
			if (next.has(taskId)) next.delete(taskId);
			else next.add(taskId);
			return next;
		});
	}

	function toggleColumn(status: TaskStatus) {
		setCollapsedColumns((prev) => {
			const next = new Set(prev);
			if (next.has(status)) next.delete(status);
			else next.add(status);
			return next;
		});
	}

	const filteredTasks = useMemo(() => {
		const q = search.trim().toLowerCase();
		return tasks.filter((item) => {
			if (repoFilter !== "all" && (item.targetRepo ?? "") !== repoFilter) return false;
			if (sourceFilter !== "all" && (item.source ?? "manual") !== sourceFilter) return false;
			if (q && !`${item.title}\n${item.notes ?? ""}`.toLowerCase().includes(q)) return false;
			return true;
		});
	}, [tasks, repoFilter, sourceFilter, search]);

	const openCount = tasks.filter((item) => item.status !== "done" && item.status !== "abandoned").length;
	const doneCount = tasks.filter((item) => item.status === "done").length;
	const abandonedCount = tasks.filter((item) => item.status === "abandoned").length;
	const visibleColumns = showAbandoned ? ALL_COLUMNS : ACTIVE_COLUMNS;

	async function handleAdd(event: FormEvent) {
		event.preventDefault();
		if (write === undefined) return;
		const trimmedTitle = title.trim();
		if (trimmedTitle.length === 0) return;
		const trimmedNotes = notes.trim();
		const result = await action.run((ctx) =>
			write.add(
				{
					title: trimmedTitle,
					priority: newPriority,
					source: "manual",
					...(trimmedNotes.length > 0 ? { notes: trimmedNotes } : {}),
					...(newRepo ? { targetRepo: newRepo, useJjWorkspace: newUseJj } : {}),
				},
				ctx,
			),
		);
		if (result.kind === "done") {
			setTitle("");
			setNotes("");
			setShowNotes(false);
		}
	}

	function handleMoveStatus(task: Task, nextStatus: TaskStatus) {
		if (write === undefined || task.status === nextStatus) return;
		void action.run((ctx) => write.update({ id: task.id, status: nextStatus }, ctx));
	}

	async function handleDelegate(task: Task) {
		if (write === undefined) return;
		setDelegatingId(task.id);
		try {
			await action.run((ctx) =>
				write.delegate(
					{
						id: task.id,
						...(task.useJjWorkspace !== undefined ? { useJjWorkspace: task.useJjWorkspace } : {}),
						requestId: uuidv7(),
					},
					ctx,
				),
			);
		} finally {
			setDelegatingId(null);
		}
	}

	async function handleDispatchCoordinator(task: Task) {
		if (write === undefined) return;
		setDelegatingId(task.id);
		try {
			await action.run((ctx) =>
				write.dispatchToCoordinator(
					{
						id: task.id,
						...(task.useJjWorkspace !== undefined ? { useJjWorkspace: task.useJjWorkspace } : {}),
					},
					ctx,
				),
			);
		} finally {
			setDelegatingId(null);
		}
	}

	async function handleStart(task: Task) {
		if (!inSession && coordinatorAvailable) {
			await handleDispatchCoordinator(task);
		} else {
			await handleDelegate(task);
		}
	}

	const defaultStartHint = inSession
		? t("startInSessionHint")
		: coordinatorAvailable
			? t("startInCoordinatorHint")
			: t("startInNewSessionHint");

	function handleCleanupWs(task: Task) {
		if (write === undefined) return;
		void action.run((ctx) => write.cleanupWorkspace({ id: task.id }, ctx));
	}

	async function handleConfirmMerge(task: Task) {
		if (write === undefined) return;
		setMergingId(task.id);
		try {
			await dispatchConfirmedMerge(mergeConfirmId, task, async () => {
				const result = await action.run((ctx) => write.approveAndMerge({ id: task.id, requestId: uuidv7() }, ctx));
				if (result.kind === "done") {
					setMergeConfirmId(null);
					setMergeSentIds((prev) => {
						const next = new Set(prev);
						next.add(task.id);
						return next;
					});
				}
			});
		} finally {
			setMergingId(null);
		}
	}

	function handleRemove(task: Task) {
		if (write === undefined) return;
		if (editingId === task.id) setEditingId(null);
		if (mergeConfirmId === task.id) setMergeConfirmId(null);
		void action.run((ctx) => write.remove({ id: task.id }, ctx));
	}

	function startEdit(task: Task) {
		setEditingId(task.id);
		setEditTitle(task.title);
		setEditNotes(task.notes ?? "");
		setEditStatus(task.status);
		setEditPriority(task.priority ?? "medium");
		setEditRepo(task.targetRepo ?? "");
		setEditUseJj(task.useJjWorkspace ?? false);
		setEditAssignee(task.assignee ?? "");
	}

	function cancelEdit() {
		setEditingId(null);
	}

	async function handleSaveEdit(event: FormEvent, task: Task) {
		event.preventDefault();
		if (write === undefined) return;
		const trimmedTitle = editTitle.trim();
		if (trimmedTitle.length === 0) return;
		const trimmedNotes = editNotes.trim();
		const trimmedAssignee = editAssignee.trim();
		const result = await action.run((ctx) =>
			write.update(
				{
					id: task.id,
					title: trimmedTitle,
					notes: trimmedNotes.length > 0 ? trimmedNotes : null,
					status: editStatus,
					priority: editPriority,
					targetRepo: editRepo || null,
					useJjWorkspace: editUseJj,
					assignee: trimmedAssignee.length > 0 ? trimmedAssignee : null,
				},
				ctx,
			),
		);
		if (result.kind === "done") {
			setEditingId(null);
		}
	}

	function handleEditKeyDown(event: KeyboardEvent) {
		if (event.key === "Escape") {
			event.preventDefault();
			cancelEdit();
		}
	}

	function handleDragStart(event: DragEvent, task: Task) {
		if (write === undefined) return;
		setDraggingId(task.id);
		event.dataTransfer.setData("text/plain", task.id);
		event.dataTransfer.effectAllowed = "move";
	}

	function handleDragEnd() {
		setDraggingId(null);
		setDropColumn(null);
	}

	function handleDragOver(event: DragEvent, status: TaskStatus) {
		if (write === undefined) return;
		event.preventDefault();
		event.dataTransfer.dropEffect = "move";
		if (dropColumn !== status) setDropColumn(status);
	}

	function handleDrop(event: DragEvent, status: TaskStatus) {
		event.preventDefault();
		setDropColumn(null);
		if (write === undefined) return;
		const rawId = (event.dataTransfer.getData("text/plain") || draggingId) as TaskId | null;
		setDraggingId(null);
		if (!rawId) return;
		const task = tasks.find((item) => item.id === rawId);
		if (!task || task.status === status) return;
		handleMoveStatus(task, status);
	}

	return (
		<div className={styles.root} data-tasks-kanban>
			<div className={styles.header}>
				<div className={styles.counts}>
					<Chip.Root variant="soft" density="compact">
						<Chip.Label data-tasks-open-count={openCount}>
							{openCount} {t("filterOpen").toLowerCase()}
						</Chip.Label>
					</Chip.Root>
					<Chip.Root variant="outline" density="compact" semantic={doneCount > 0 ? "positive" : "neutral"}>
						<Chip.Label data-tasks-done-count={doneCount}>
							{doneCount} {t("filterDone").toLowerCase()}
						</Chip.Label>
					</Chip.Root>
					{write === undefined && (
						<Chip.Root variant="outline" density="compact">
							<Chip.Label>{t("readOnly")}</Chip.Label>
						</Chip.Root>
					)}
				</div>

				<div className={styles.filterRow}>
					<Input placeholder="Filter cards…" value={search} onChange={(event) => setSearch(event.target.value)} />
					<select
						aria-label="Filter by repository"
						className={styles.select}
						value={repoFilter}
						onChange={(event) => setRepoFilter(event.target.value)}
					>
						<option value="all">All repos</option>
						{repos.map((repo) => (
							<option key={repo.path} value={repo.path}>
								{repo.name}
								{repo.hasJj ? " (jj)" : ""}
							</option>
						))}
					</select>
					<select
						aria-label="Filter by source"
						className={styles.select}
						value={sourceFilter}
						onChange={(event) => setSourceFilter(event.target.value as "all" | TaskSource)}
					>
						<option value="all">All sources</option>
						<option value="manual">Manual</option>
						<option value="tech-watchlist">Tech watchlist</option>
						<option value="business-watchlist">Business watchlist</option>
						<option value="homelab-maintainer">Homelab maintainer</option>
					</select>
					<Button
						type="button"
						hierarchy="tertiary"
						density="compact"
						onClick={() => setShowAbandoned((prev) => !prev)}
					>
						{showAbandoned ? "Hide abandoned" : `Abandoned (${abandonedCount})`}
					</Button>
				</div>
			</div>

			{write !== undefined && (
				<form className={styles.composer} onSubmit={handleAdd}>
					<div className={styles.composerRow}>
						<Input
							className={styles.titleInput}
							data-tasks-title-input
							placeholder={t("addPlaceholder")}
							value={title}
							onChange={(event) => setTitle(event.target.value)}
						/>
						<select
							aria-label="Priority"
							className={styles.select}
							value={newPriority}
							onChange={(event) => setNewPriority(event.target.value as TaskPriority)}
						>
							<option value="high">High</option>
							<option value="medium">Medium</option>
							<option value="low">Low</option>
						</select>
						<select
							aria-label="Target repository"
							className={styles.select}
							value={newRepo}
							onChange={(event) => {
								const next = event.target.value;
								setNewRepo(next);
								const found = repos.find((r) => r.path === next);
								setNewUseJj(Boolean(found?.hasJj));
							}}
						>
							<option value="">No repo</option>
							{repos.map((repo) => (
								<option key={repo.path} value={repo.path}>
									{repo.name}
									{repo.hasJj ? " (jj)" : ""}
								</option>
							))}
						</select>
						{newRepo && repos.find((r) => r.path === newRepo)?.hasJj ? (
							<label className={styles.checkLabel}>
								<input
									type="checkbox"
									checked={newUseJj}
									onChange={(event) => setNewUseJj(event.target.checked)}
								/>
								jj ws
							</label>
						) : null}
						<Button type="button" hierarchy="tertiary" onClick={() => setShowNotes((prev) => !prev)}>
							{t("addNotes")}
						</Button>
						<Button
							type="submit"
							data-tasks-add-button
							disabled={title.trim().length === 0 || action.pending}
							pending={action.pending && delegatingId === null}
						>
							<AddIcon />
							{t("addButton")}
						</Button>
					</div>
					{showNotes && (
						<TextArea
							data-tasks-notes-input
							placeholder={t("notesPlaceholder")}
							value={notes}
							onChange={(event) => setNotes(event.target.value)}
							rows={2}
						/>
					)}
				</form>
			)}

			<ErrorLine text={action.error} />

			<div className={styles.board}>
				{visibleColumns.map((col) => {
					const columnTasks = filteredTasks.filter((item) => item.status === col.status);
					const colIndex = STATUS_ORDER.indexOf(col.status);
					const prevStatus = colIndex > 0 ? STATUS_ORDER[colIndex - 1] : undefined;
					const nextStatus = colIndex < STATUS_ORDER.length - 1 ? STATUS_ORDER[colIndex + 1] : undefined;
					const isDropTarget = dropColumn === col.status;
					const isCollapsed = collapsedColumns.has(col.status);

					return (
						<section
							key={col.status}
							aria-label={t(col.labelKey)}
							className={`${styles.column} ${isCollapsed ? styles.columnCollapsed : ""} ${isDropTarget ? styles.columnDropActive : ""}`}
							data-kanban-column={col.status}
							data-kanban-collapsed={isCollapsed ? "true" : "false"}
							onDragOver={(event) => handleDragOver(event, col.status)}
							onDragLeave={() => {
								if (dropColumn === col.status) setDropColumn(null);
							}}
							onDrop={(event) => handleDrop(event, col.status)}
						>
							<button
								type="button"
								className={styles.columnHeader}
								aria-expanded={!isCollapsed}
								data-kanban-column-toggle={col.status}
								onClick={() => toggleColumn(col.status)}
							>
								<span className={styles.columnHeaderLeft}>
									{isCollapsed ? <ExpandMoreIcon /> : <ExpandLessIcon />}
									<Text className={styles.columnTitle}>{t(col.labelKey)}</Text>
								</span>
								<Chip.Root variant="soft" density="compact" semantic={col.semantic}>
									<Chip.Label data-kanban-count={col.status}>{columnTasks.length}</Chip.Label>
								</Chip.Root>
							</button>

							{!isCollapsed &&
								(columnTasks.length === 0 ? (
									<Text className={styles.columnEmpty}>{t("emptyColumn")}</Text>
								) : (
									<ul className={styles.columnList}>
										{columnTasks.map((task) => {
											const isDone = task.status === "done";
											const isClosed = isDone || task.status === "abandoned";
											const isDelegating = delegatingId === task.id;
											const isConfirmingMerge = mergeConfirmId === task.id;
											const isMerging = mergingId === task.id;
											const mergeSent = mergeSentIds.has(task.id);
											const offerMerge = write !== undefined && canOfferMergeSignal(task);
											const startLabel = isDelegating ? t("delegating") : defaultStartHint;
											const isEditing = editingId === task.id && write !== undefined;
											return (
												<li
													key={task.id}
													className={`${styles.card} ${write !== undefined && !isEditing ? styles.cardDraggable : ""} ${isDone && !isEditing ? styles.cardDone : ""}`}
													draggable={write !== undefined && !isEditing}
													onDragStart={(event) => handleDragStart(event, task)}
													onDragEnd={handleDragEnd}
													data-task-item={task.id}
													data-task-status={task.status}
												>
													{isEditing ? (
														<form
															className={styles.editForm}
															data-task-edit-form={task.id}
															onKeyDown={handleEditKeyDown}
															onSubmit={(event) => void handleSaveEdit(event, task)}
														>
															<Input
																data-task-edit-title
																placeholder={t("addPlaceholder")}
																value={editTitle}
																onChange={(event) => setEditTitle(event.target.value)}
															/>
															<TextArea
																data-task-edit-notes
																placeholder={t("notesPlaceholder")}
																value={editNotes}
																onChange={(event) => setEditNotes(event.target.value)}
																rows={2}
															/>
															<div className={styles.editMetaRow}>
																<select
																	aria-label="Stage"
																	className={styles.select}
																	value={editStatus}
																	onChange={(event) => setEditStatus(event.target.value as TaskStatus)}
																>
																	{ALL_COLUMNS.map((c) => (
																		<option key={c.status} value={c.status}>
																			{t(c.labelKey)}
																		</option>
																	))}
																</select>
																<select
																	aria-label="Priority"
																	className={styles.select}
																	value={editPriority}
																	onChange={(event) =>
																		setEditPriority(event.target.value as TaskPriority)
																	}
																>
																	<option value="high">High</option>
																	<option value="medium">Medium</option>
																	<option value="low">Low</option>
																</select>
																<select
																	aria-label="Target repository"
																	className={styles.select}
																	value={editRepo}
																	onChange={(event) => {
																		const next = event.target.value;
																		setEditRepo(next);
																		const found = repos.find((r) => r.path === next);
																		setEditUseJj(Boolean(found?.hasJj));
																	}}
																>
																	<option value="">No repo</option>
																	{repos.map((repo) => (
																		<option key={repo.path} value={repo.path}>
																			{repo.name}
																			{repo.hasJj ? " (jj)" : ""}
																		</option>
																	))}
																</select>
																{editRepo && repos.find((r) => r.path === editRepo)?.hasJj ? (
																	<label className={styles.checkLabel}>
																		<input
																			type="checkbox"
																			checked={editUseJj}
																			onChange={(event) => setEditUseJj(event.target.checked)}
																		/>
																		jj ws
																	</label>
																) : null}
																<Input
																	data-task-edit-assignee
																	placeholder={t("assigneePlaceholder")}
																	value={editAssignee}
																	onChange={(event) => setEditAssignee(event.target.value)}
																/>
															</div>
															<div className={styles.editActions}>
																<Button
																	type="button"
																	hierarchy="tertiary"
																	density="compact"
																	onClick={cancelEdit}
																>
																	{t("cancel")}
																</Button>
																<Button
																	type="submit"
																	density="compact"
																	data-task-edit-save
																	disabled={editTitle.trim().length === 0 || action.pending}
																	pending={action.pending}
																>
																	{t("save")}
																</Button>
															</div>
														</form>
													) : (
														<>
															<div className={styles.cardBody}>
																<div className={styles.cardTitleRow}>
																	<Text
																		className={`${styles.cardTitle} ${isDone ? styles.cardTitleDone : ""}`}
																	>
																		{task.title}
																	</Text>
																	{task.priority && task.priority !== "medium" ? (
																		<Chip.Root
																			variant="soft"
																			density="compact"
																			semantic={task.priority === "high" ? "negative" : "neutral"}
																		>
																			<Chip.Label>{task.priority}</Chip.Label>
																		</Chip.Root>
																	) : null}
																</div>
																<div className={styles.metaBadges}>
																	{task.targetRepo ? (
																		<Chip.Root variant="outline" density="compact">
																			<Chip.Label>
																				{repoShortName(task.targetRepo, repos)}
																			</Chip.Label>
																		</Chip.Root>
																	) : null}
																	{task.source && task.source !== "manual" ? (
																		<Chip.Root variant="soft" density="compact">
																			<Chip.Label>{sourceBadge(task.source)}</Chip.Label>
																		</Chip.Root>
																	) : null}
																	{task.jjWorkspaceName ? (
																		<JjWorkspaceBadge
																			label={t("openRepoDiffs", task.jjWorkspaceName)}
																			sessionParts={sessionParts}
																			side={side}
																			task={task}
																		/>
																	) : task.useJjWorkspace ? (
																		<Chip.Root variant="outline" density="compact">
																			<Chip.Label>jj ws</Chip.Label>
																		</Chip.Root>
																	) : null}
																	{task.assignee ? (
																		<Chip.Root variant="outline" density="compact">
																			<Chip.Label>@{task.assignee}</Chip.Label>
																		</Chip.Root>
																	) : null}
																	{task.sessionId ? (
																		<a
																			className={styles.sessionLink}
																			href={links.href({
																				kind: "workspace",
																				workspace: task.sessionId,
																			})}
																		>
																			session
																		</a>
																	) : null}
																</div>
																{task.notes && (
																	<>
																		<button
																			type="button"
																			className={styles.cardNotesToggle}
																			aria-expanded={expandedNotes.has(task.id)}
																			data-task-notes-toggle={task.id}
																			onClick={() => toggleNotes(task.id)}
																		>
																			{expandedNotes.has(task.id) ? (
																				<ExpandLessIcon />
																			) : (
																				<ExpandMoreIcon />
																			)}
																			<span>{t("addNotes")}</span>
																		</button>
																		{expandedNotes.has(task.id) && (
																			<Text className={styles.cardNotes} data-task-notes={task.id}>
																				{task.notes}
																			</Text>
																		)}
																	</>
																)}
																{offerMerge && (
																	<div className={styles.mergeSection}>
																		{isConfirmingMerge ? (
																			<div
																				className={styles.mergeConfirm}
																				role="alertdialog"
																				aria-label={t("approveMergeConfirmTitle")}
																				data-task-merge-confirm={task.id}
																				onKeyDown={(event) => {
																					if (event.key === "Escape") {
																						event.preventDefault();
																						event.stopPropagation();
																						setMergeConfirmId(null);
																					}
																				}}
																			>
																				<Text className={styles.mergeConfirmTitle}>
																					{t("approveMergeConfirmTitle")}
																				</Text>
																				<div className={styles.mergeConfirmMeta}>
																					<span title={task.sessionId}>
																						{t(
																							"approveMergeTargetSession",
																							shortSessionId(task.sessionId!),
																						)}
																					</span>
																					{task.jjWorkspaceName ? (
																						<span
																							title={
																								task.jjWorkspacePath ?? task.jjWorkspaceName
																							}
																						>
																							{t(
																								"approveMergeTargetWorkspace",
																								task.jjWorkspaceName,
																							)}
																						</span>
																					) : null}
																				</div>
																				<Text className={styles.mergeConfirmHint}>
																					{t("approveMergeConfirmHint")}
																				</Text>
																				<div className={styles.mergeConfirmActions}>
																					<Button
																						type="button"
																						hierarchy="tertiary"
																						density="compact"
																						data-task-merge-cancel={task.id}
																						disabled={isMerging}
																						onPointerDown={(event) => event.stopPropagation()}
																						onMouseDown={(event) => event.stopPropagation()}
																						onClick={(event) => {
																							event.stopPropagation();
																							setMergeConfirmId(null);
																						}}
																					>
																						{t("cancel")}
																					</Button>
																					<Button
																						type="button"
																						hierarchy="primary"
																						density="compact"
																						data-task-merge-submit={task.id}
																						disabled={action.pending}
																						pending={isMerging}
																						onPointerDown={(event) => event.stopPropagation()}
																						onMouseDown={(event) => event.stopPropagation()}
																						onClick={(event) => {
																							event.stopPropagation();
																							void handleConfirmMerge(task);
																						}}
																					>
																						{isMerging
																							? t("approveMergeSending")
																							: t("approveMergeConfirmAction")}
																					</Button>
																				</div>
																			</div>
																		) : (
																			<div className={styles.mergeRow}>
																				<Button
																					type="button"
																					hierarchy="secondary"
																					density="compact"
																					className={styles.mergeBtn}
																					aria-label={t("approveMerge")}
																					title={t("approveMergeConfirmHint")}
																					data-task-merge-button={task.id}
																					disabled={action.pending}
																					iconStart={<TaskAltIcon />}
																					onPointerDown={(event) => event.stopPropagation()}
																					onMouseDown={(event) => event.stopPropagation()}
																					onDragStart={(event) => {
																						event.preventDefault();
																						event.stopPropagation();
																					}}
																					onClick={(event) => {
																						event.stopPropagation();
																						setMergeConfirmId(task.id);
																					}}
																				>
																					{t("approveMerge")}
																				</Button>
																				{mergeSent ? (
																					<Chip.Root
																						variant="soft"
																						density="compact"
																						semantic="positive"
																					>
																						<Chip.Label data-task-merge-sent={task.id}>
																							{t("approveMergeSent")}
																						</Chip.Label>
																					</Chip.Root>
																				) : null}
																			</div>
																		)}
																	</div>
																)}
															</div>

															{write !== undefined && (
																<div className={styles.cardFooter}>
																	<div className={styles.cardMoveGroup}>
																		{prevStatus && (
																			<IconButton
																				type="button"
																				hierarchy="tertiary"
																				density="compact"
																				aria-label={t("moveLeft")}
																				data-task-move-left={task.id}
																				disabled={action.pending}
																				onClick={() => handleMoveStatus(task, prevStatus)}
																			>
																				<ChevronLeftIcon />
																			</IconButton>
																		)}
																		{nextStatus && (
																			<IconButton
																				type="button"
																				hierarchy="tertiary"
																				density="compact"
																				aria-label={t("moveRight")}
																				data-task-move-right={task.id}
																				disabled={action.pending}
																				onClick={() => handleMoveStatus(task, nextStatus)}
																			>
																				<ChevronRightIcon />
																			</IconButton>
																		)}
																	</div>

																	<div className={styles.cardActions}>
																		{!isClosed && !task.sessionId && (
																			<div className={styles.startGroup}>
																				<Tooltip.Root>
																					<Tooltip.Trigger
																						render={
																							<IconButton
																								type="button"
																								hierarchy="tertiary"
																								density="compact"
																								className={styles.startPrimary}
																								aria-label={startLabel}
																								title={startLabel}
																								data-task-delegate={task.id}
																								data-delegating={
																									isDelegating ? "true" : undefined
																								}
																								disabled={action.pending}
																								onClick={() => void handleStart(task)}
																							/>
																						}
																					>
																						<CallSplitIcon />
																					</Tooltip.Trigger>
																					<Tooltip.Portal>
																						<Tooltip.Positioner sideOffset={6}>
																							<Tooltip.Popup>{startLabel}</Tooltip.Popup>
																						</Tooltip.Positioner>
																					</Tooltip.Portal>
																				</Tooltip.Root>
																				{coordinatorAvailable && (
																					<Menu.Root>
																						<Menu.Trigger
																							render={
																								<IconButton
																									type="button"
																									hierarchy="tertiary"
																									density="compact"
																									className={styles.startTrigger}
																									aria-label={t("startOptions")}
																									title={t("startOptions")}
																									data-task-start-menu={task.id}
																									disabled={action.pending}
																								/>
																							}
																						>
																							<ExpandMoreIcon />
																						</Menu.Trigger>
																						<Menu.Portal>
																							<Menu.Positioner align="end" sideOffset={4}>
																								<Menu.Popup>
																									{inSession ? (
																										<Menu.Item
																											closeOnClick
																											data-task-coordinator={task.id}
																											icon={<CallSplitIcon />}
																											onClick={() =>
																												void handleDispatchCoordinator(task)
																											}
																										>
																											{t("dispatchCoordinator")}
																										</Menu.Item>
																									) : (
																										<Menu.Item
																											closeOnClick
																											data-task-standalone={task.id}
																											icon={<SmartToyIcon />}
																											onClick={() =>
																												void handleDelegate(task)
																											}
																										>
																											{t("standaloneSession")}
																										</Menu.Item>
																									)}
																								</Menu.Popup>
																							</Menu.Positioner>
																						</Menu.Portal>
																					</Menu.Root>
																				)}
																			</div>
																		)}
																		{isClosed && task.jjWorkspaceName && (
																			<Button
																				type="button"
																				hierarchy="tertiary"
																				density="compact"
																				disabled={action.pending}
																				onClick={() => handleCleanupWs(task)}
																			>
																				{t("cleanWorkspace")}
																			</Button>
																		)}
																		<IconButton
																			type="button"
																			hierarchy="tertiary"
																			density="compact"
																			aria-label={t("edit")}
																			data-task-edit={task.id}
																			disabled={action.pending}
																			onClick={() => startEdit(task)}
																		>
																			<EditIcon />
																		</IconButton>
																		<IconButton
																			type="button"
																			hierarchy="tertiary"
																			density="compact"
																			aria-label={t("remove")}
																			data-task-remove={task.id}
																			disabled={action.pending}
																			onClick={() => handleRemove(task)}
																		>
																			<DeleteIcon />
																		</IconButton>
																	</div>
																</div>
															)}
														</>
													)}
												</li>
											);
										})}
									</ul>
								))}
						</section>
					);
				})}
			</div>
		</div>
	);
}

function JjWorkspaceBadge({
	task,
	label,
	side,
	sessionParts,
}: {
	readonly task: Task;
	readonly label: string;
	readonly side: ReturnType<typeof useSessionSide>;
	readonly sessionParts: readonly SessionPart[] | undefined;
}) {
	const name = task.jjWorkspaceName;
	if (!name) return null;
	const opener = resolveJjWorkspaceDiffOpener(task, { side, sessionParts, navigate });
	if (!opener) {
		return (
			<Chip.Root variant="outline" density="compact">
				<Chip.Label>jj: {name}</Chip.Label>
			</Chip.Root>
		);
	}
	return (
		<button
			type="button"
			className={styles.jjWsLink}
			draggable={false}
			aria-label={label}
			title={label}
			data-task-jj-ws-link={task.id}
			data-task-jj-ws-path={task.jjWorkspacePath}
			onPointerDown={(event) => event.stopPropagation()}
			onMouseDown={(event) => event.stopPropagation()}
			onKeyDown={(event) => event.stopPropagation()}
			onDragStart={(event) => {
				event.preventDefault();
				event.stopPropagation();
			}}
			onClick={(event) => {
				event.stopPropagation();
				opener();
			}}
		>
			<CallSplitIcon />
			<span>jj: {name}</span>
		</button>
	);
}
