// The tasks plugin on the page: registers the unified Kanban `TaskListKind` board with
// collapsible columns (`Backlog`, `Working`, `Review`, `Blocked`, `Done` + toggleable `Abandoned`),
// drag-and-drop, inline editing, repo/source filters, colocated `jj` workspace isolation,
// clickable session links, Coding rail button, mentions, and translations.

import { Button, IconButton, Input, Menu, Popover, Text, TextArea, Tooltip } from "@earendil-works/elanor-react";
import { defineFacet, PI_WORKSPACE, type ThingId, Translations, uuidv7 } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import {
	AddIcon,
	type AppProps,
	appView,
	CallSplitIcon,
	CheckIcon,
	ChevronLeftIcon,
	ChevronRightIcon,
	type Command,
	command,
	DeleteIcon,
	DescriptionIcon,
	EditIcon,
	ErrorLine,
	ExpandLessIcon,
	ExpandMoreIcon,
	LinkIcon,
	MoreHorizIcon,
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
import { sliceDoneColumn } from "./done-view.ts";
import { TasksTile } from "./home-tile.tsx";
import { canOfferMergeSignal, dispatchConfirmedMerge, shortSessionId } from "./merge-signal.ts";
import { messages } from "./messages.ts";
import { tasksPlugin } from "./plugin.ts";
import { resolveJjWorkspaceDiffOpener, shortJjWorkspaceLabel } from "./repo-diff-link.ts";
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
	readonly dotClass: string;
};

const ACTIVE_COLUMNS: readonly ColumnDef[] = [
	{ status: "todo", labelKey: "statusTodo", dotClass: styles.columnDotTodo },
	{ status: "in_progress", labelKey: "statusInProgress", dotClass: styles.columnDotWorking },
	{ status: "review", labelKey: "statusReview", dotClass: styles.columnDotReview },
	{ status: "blocked", labelKey: "statusBlocked", dotClass: styles.columnDotBlocked },
	{ status: "done", labelKey: "statusDone", dotClass: styles.columnDotDone },
];

const ALL_COLUMNS: readonly ColumnDef[] = [
	...ACTIVE_COLUMNS,
	{ status: "abandoned", labelKey: "statusAbandoned", dotClass: styles.columnDotTodo },
];

const STATUS_LABEL_KEYS: Record<TaskStatus, ColumnDef["labelKey"]> = {
	todo: "statusTodo",
	in_progress: "statusInProgress",
	review: "statusReview",
	blocked: "statusBlocked",
	done: "statusDone",
	abandoned: "statusAbandoned",
};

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
	const [showAllDone, setShowAllDone] = useState(false);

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

	const isFiltered = search.trim().length > 0 || repoFilter !== "all" || sourceFilter !== "all";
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
					<span className={styles.badge} data-tasks-open-count={openCount}>
						{openCount} {t("filterOpen").toLowerCase()}
					</span>
					<span
						className={`${styles.badge} ${doneCount > 0 ? styles.badgePositive : styles.badgeNeutral}`}
						data-tasks-done-count={doneCount}
					>
						{doneCount} {t("filterDone").toLowerCase()}
					</span>
					{write === undefined && (
						<span className={`${styles.badge} ${styles.badgeNeutral}`}>{t("readOnly")}</span>
					)}
				</div>

				<div className={styles.filterRow}>
					<Input
						className={`${styles.fieldMd} ${styles.searchInput}`}
						placeholder="Filter cards…"
						value={search}
						onChange={(event) => setSearch(event.target.value)}
					/>
					<select
						aria-label="Filter by repository"
						className={styles.fieldMd}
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
						className={styles.fieldMd}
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
						aria-pressed={showAbandoned}
						className={`${styles.btnMd} ${showAbandoned ? styles.btnSubtle : styles.btnGhost}`}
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
							className={`${styles.fieldMd} ${styles.titleInput}`}
							data-tasks-title-input
							placeholder={t("addPlaceholder")}
							value={title}
							onChange={(event) => setTitle(event.target.value)}
						/>
						<select
							aria-label="Priority"
							className={styles.fieldMd}
							value={newPriority}
							onChange={(event) => setNewPriority(event.target.value as TaskPriority)}
						>
							<option value="high">High</option>
							<option value="medium">Medium</option>
							<option value="low">Low</option>
						</select>
						<select
							aria-label="Target repository"
							className={styles.fieldMd}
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
						<Button
							type="button"
							hierarchy="tertiary"
							aria-expanded={showNotes}
							className={`${styles.btnMd} ${showNotes ? styles.btnSubtle : styles.btnGhost}`}
							onClick={() => setShowNotes((prev) => !prev)}
						>
							{t("addNotes")}
						</Button>
						<Button
							type="submit"
							className={`${styles.btnMd} ${styles.btnPrimary}`}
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
							className={styles.textAreaControl}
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
					const doneSlice =
						col.status === "done"
							? sliceDoneColumn(columnTasks, { expanded: showAllDone, isFiltered })
							: undefined;
					const visibleColumnTasks = doneSlice ? doneSlice.visible : columnTasks;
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
									<span className={`${styles.columnDot} ${col.dotClass}`} aria-hidden="true" />
									<span className={styles.columnTitle}>{t(col.labelKey)}</span>
									<span className={styles.columnCount} data-kanban-count={col.status}>
										{columnTasks.length}
									</span>
								</span>
								{isCollapsed ? (
									<ExpandMoreIcon className={styles.columnChevron} />
								) : (
									<ExpandLessIcon className={styles.columnChevron} />
								)}
							</button>

							{!isCollapsed &&
								(columnTasks.length === 0 ? (
									<Text className={styles.columnEmpty}>{t("emptyColumn")}</Text>
								) : (
									<ul className={styles.columnList}>
										{visibleColumnTasks.map((task) => {
											const isDone = task.status === "done";
											const isClosed = isDone || task.status === "abandoned";
											const isDelegating = delegatingId === task.id;
											const isConfirmingMerge = mergeConfirmId === task.id;
											const isMerging = mergingId === task.id;
											const mergeSent = mergeSentIds.has(task.id);
											const offerMerge = write !== undefined && canOfferMergeSignal(task);
											const startLabel = isDelegating ? t("delegating") : defaultStartHint;
											const isEditing = editingId === task.id && write !== undefined;
											const isDragging = draggingId === task.id;
											const repoLabel = task.targetRepo ? repoShortName(task.targetRepo, repos) : undefined;
											const showPriority = task.priority === "high" || task.priority === "low";
											const showSource = task.source !== undefined && task.source !== "manual";
											const hasMetaBand =
												showPriority || repoLabel !== undefined || showSource || Boolean(task.assignee);
											const canStart = write !== undefined && !isClosed && !task.sessionId;
											const hasContext =
												Boolean(task.jjWorkspaceName) ||
												Boolean(task.useJjWorkspace) ||
												Boolean(task.sessionId);
											const hasFooter = hasContext || write !== undefined;

											return (
												<li
													key={task.id}
													className={`${styles.card} ${write !== undefined && !isEditing ? styles.cardDraggable : ""} ${isDragging ? styles.cardDragging : ""} ${isDone && !isEditing ? styles.cardDone : ""}`}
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
																className={styles.fieldMd}
																data-task-edit-title
																placeholder={t("addPlaceholder")}
																value={editTitle}
																onChange={(event) => setEditTitle(event.target.value)}
															/>
															<TextArea
																className={styles.textAreaControl}
																data-task-edit-notes
																placeholder={t("notesPlaceholder")}
																value={editNotes}
																onChange={(event) => setEditNotes(event.target.value)}
																rows={2}
															/>
															<div className={styles.editMetaRow}>
																<div className={styles.editMetaGrid}>
																	<select
																		aria-label="Stage"
																		className={styles.fieldMd}
																		value={editStatus}
																		onChange={(event) =>
																			setEditStatus(event.target.value as TaskStatus)
																		}
																	>
																		{ALL_COLUMNS.map((c) => (
																			<option key={c.status} value={c.status}>
																				{t(c.labelKey)}
																			</option>
																		))}
																	</select>
																	<select
																		aria-label="Priority"
																		className={styles.fieldMd}
																		value={editPriority}
																		onChange={(event) =>
																			setEditPriority(event.target.value as TaskPriority)
																		}
																	>
																		<option value="high">High</option>
																		<option value="medium">Medium</option>
																		<option value="low">Low</option>
																	</select>
																</div>
																<select
																	aria-label="Target repository"
																	className={styles.fieldMd}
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
																	className={styles.fieldMd}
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
																	className={`${styles.btnMd} ${styles.btnGhost}`}
																	onClick={cancelEdit}
																>
																	{t("cancel")}
																</Button>
																<Button
																	type="submit"
																	className={`${styles.btnMd} ${styles.btnPrimary}`}
																	data-task-edit-save
																	disabled={editTitle.trim().length === 0 || action.pending}
																	pending={action.pending}
																>
																	{t("save")}
																</Button>
															</div>
														</form>
													) : (
														<div className={styles.cardMain}>
															{hasMetaBand && (
																<div className={styles.cardMeta}>
																	<div className={styles.cardMetaLeft}>
																		{showPriority && (
																			<span
																				className={`${styles.priorityMark} ${task.priority === "high" ? styles.priorityHigh : styles.priorityLow}`}
																				title={
																					task.priority === "high"
																						? t("priorityHigh")
																						: t("priorityLow")
																				}
																			>
																				<span className={styles.priorityDot} aria-hidden="true" />
																				<span>
																					{task.priority === "high"
																						? t("priorityHigh")
																						: t("priorityLow")}
																				</span>
																			</span>
																		)}
																		{showPriority && (repoLabel || showSource) && (
																			<span className={styles.metaSep} aria-hidden="true">
																				·
																			</span>
																		)}
																		{repoLabel && (
																			<span className={styles.metaRepo} title={task.targetRepo}>
																				{repoLabel}
																			</span>
																		)}
																		{repoLabel && showSource && (
																			<span className={styles.metaSep} aria-hidden="true">
																				·
																			</span>
																		)}
																		{showSource && task.source && (
																			<span className={styles.metaSource}>
																				{sourceBadge(task.source)}
																			</span>
																		)}
																	</div>
																	{task.assignee && (
																		<span className={styles.metaAssignee} title={`@${task.assignee}`}>
																			@{task.assignee}
																		</span>
																	)}
																</div>
															)}

															<p
																className={`${styles.cardTitle} ${isDone ? styles.cardTitleDone : ""}`}
																title={task.title.length > 72 ? task.title : undefined}
															>
																{task.title}
															</p>

															{task.notes && (
																<>
																	<button
																		type="button"
																		className={styles.cardNotesToggle}
																		aria-expanded={expandedNotes.has(task.id)}
																		data-task-notes-toggle={task.id}
																		onPointerDown={(event) => event.stopPropagation()}
																		onMouseDown={(event) => event.stopPropagation()}
																		onClick={(event) => {
																			event.stopPropagation();
																			toggleNotes(task.id);
																		}}
																	>
																		<DescriptionIcon />
																		<span>{t("addNotes")}</span>
																		{expandedNotes.has(task.id) ? (
																			<ExpandLessIcon />
																		) : (
																			<ExpandMoreIcon />
																		)}
																	</button>
																	{expandedNotes.has(task.id) && (
																		<Text className={styles.cardNotes} data-task-notes={task.id}>
																			{task.notes}
																		</Text>
																	)}
																</>
															)}

															{hasFooter && (
																<div className={styles.cardFooter}>
																	<div className={styles.cardContext}>
																		{task.jjWorkspaceName ? (
																			<JjWorkspaceBadge
																				label={t("openRepoDiffs", task.jjWorkspaceName)}
																				repoName={repoLabel}
																				sessionParts={sessionParts}
																				side={side}
																				task={task}
																			/>
																		) : task.useJjWorkspace ? (
																			<span className={styles.jjWsStatic} title={t("jjPending")}>
																				<CallSplitIcon />
																				<span>{t("jjPending")}</span>
																			</span>
																		) : null}
																		{task.sessionId ? (
																			<a
																				className={`${styles.iconSmGhost} ${styles.sessionLinkHover}`}
																				aria-label={t(
																					"openSession",
																					shortSessionId(task.sessionId),
																				)}
																				title={t("openSession", task.sessionId)}
																				href={links.href({
																					kind: "workspace",
																					workspace: task.sessionId,
																				})}
																				onPointerDown={(event) => event.stopPropagation()}
																				onMouseDown={(event) => event.stopPropagation()}
																				onClick={(event) => event.stopPropagation()}
																			>
																				<LinkIcon />
																			</a>
																		) : null}
																	</div>

																	{write !== undefined && (
																		<div className={styles.cardActions}>
																			{offerMerge && (
																				<Popover.Root
																					open={isConfirmingMerge}
																					onOpenChange={(open) => {
																						if (!open && isMerging) return;
																						setMergeConfirmId(open ? task.id : null);
																					}}
																				>
																					<Popover.Trigger
																						render={
																							<IconButton
																								type="button"
																								hierarchy="tertiary"
																								density="compact"
																								className={`${styles.iconSmSubtle} ${styles.mergeBtn} ${mergeSent ? styles.mergeBtnSent : ""}`}
																								aria-label={
																									mergeSent
																										? t("approveMergeSent")
																										: t("approveMerge")
																								}
																								title={
																									mergeSent
																										? t("approveMergeSent")
																										: t("approveMerge")
																								}
																								data-task-merge-button={task.id}
																								data-task-merge-sent={
																									mergeSent ? task.id : undefined
																								}
																								disabled={action.pending}
																								onPointerDown={(event) =>
																									event.stopPropagation()
																								}
																								onMouseDown={(event) => event.stopPropagation()}
																								onDragStart={(event) => {
																									event.preventDefault();
																									event.stopPropagation();
																								}}
																								onClick={(event) => event.stopPropagation()}
																							/>
																						}
																					>
																						{mergeSent ? <CheckIcon /> : <GitMergeIcon />}
																					</Popover.Trigger>
																					<Popover.Portal>
																						<Popover.Positioner
																							align="end"
																							side="bottom"
																							sideOffset={6}
																						>
																							<Popover.Popup
																								className={styles.mergePopover}
																								role="alertdialog"
																								aria-label={t("approveMergeConfirmTitle")}
																								data-task-merge-confirm={task.id}
																								onPointerDown={(event) =>
																									event.stopPropagation()
																								}
																								onMouseDown={(event) => event.stopPropagation()}
																								onKeyDown={(event) => {
																									if (event.key === "Escape") {
																										event.preventDefault();
																										event.stopPropagation();
																										setMergeConfirmId(null);
																									}
																								}}
																							>
																								<Popover.Title
																									className={styles.mergeConfirmTitle}
																								>
																									{t("approveMergeConfirmTitle")}
																								</Popover.Title>
																								<div className={styles.mergeConfirmMeta}>
																									<div className={styles.mergeMetaRow}>
																										<span className={styles.mergeMetaKey}>
																											Session
																										</span>
																										<span
																											className={styles.mergeMetaVal}
																											title={task.sessionId}
																										>
																											{shortSessionId(task.sessionId ?? "")}
																										</span>
																									</div>
																									{task.jjWorkspaceName ? (
																										<div className={styles.mergeMetaRow}>
																											<span className={styles.mergeMetaKey}>
																												Workspace
																											</span>
																											<span
																												className={styles.mergeMetaVal}
																												title={
																													task.jjWorkspacePath ??
																													task.jjWorkspaceName
																												}
																											>
																												{shortJjWorkspaceLabel(
																													task.jjWorkspaceName,
																													repoLabel,
																												)}
																											</span>
																										</div>
																									) : null}
																								</div>
																								<Popover.Description
																									className={styles.mergeConfirmHint}
																								>
																									{t("approveMergeConfirmHint")}
																								</Popover.Description>
																								<div className={styles.mergeConfirmActions}>
																									<Button
																										type="button"
																										hierarchy="tertiary"
																										className={`${styles.btnMd} ${styles.btnGhost}`}
																										data-task-merge-cancel={task.id}
																										disabled={isMerging}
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
																										semantic="positive"
																										className={`${styles.btnMd} ${styles.btnPrimary}`}
																										data-task-merge-submit={task.id}
																										disabled={action.pending}
																										pending={isMerging}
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
																							</Popover.Popup>
																						</Popover.Positioner>
																					</Popover.Portal>
																				</Popover.Root>
																			)}

																			{canStart && (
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
																									onPointerDown={(event) =>
																										event.stopPropagation()
																									}
																									onMouseDown={(event) =>
																										event.stopPropagation()
																									}
																									onClick={(event) => {
																										event.stopPropagation();
																										void handleStart(task);
																									}}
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
																										onPointerDown={(event) =>
																											event.stopPropagation()
																										}
																										onMouseDown={(event) =>
																											event.stopPropagation()
																										}
																										onClick={(event) =>
																											event.stopPropagation()
																										}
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
																													void handleDispatchCoordinator(
																														task,
																													)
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

																			<Menu.Root>
																				<Menu.Trigger
																					render={
																						<IconButton
																							type="button"
																							hierarchy="tertiary"
																							density="compact"
																							className={styles.iconSmGhost}
																							aria-label={t("cardActions")}
																							title={t("cardActions")}
																							data-task-menu={task.id}
																							disabled={action.pending}
																							onPointerDown={(event) => event.stopPropagation()}
																							onMouseDown={(event) => event.stopPropagation()}
																							onClick={(event) => event.stopPropagation()}
																						/>
																					}
																				>
																					<MoreHorizIcon />
																				</Menu.Trigger>
																				<Menu.Portal>
																					<Menu.Positioner align="end" sideOffset={4}>
																						<Menu.Popup>
																							{prevStatus && (
																								<Menu.Item
																									closeOnClick
																									data-task-move-left={task.id}
																									icon={<ChevronLeftIcon />}
																									onClick={() =>
																										handleMoveStatus(task, prevStatus)
																									}
																								>
																									{t(
																										"moveToColumn",
																										t(STATUS_LABEL_KEYS[prevStatus]),
																									)}
																								</Menu.Item>
																							)}
																							{nextStatus && (
																								<Menu.Item
																									closeOnClick
																									data-task-move-right={task.id}
																									icon={<ChevronRightIcon />}
																									onClick={() =>
																										handleMoveStatus(task, nextStatus)
																									}
																								>
																									{t(
																										"moveToColumn",
																										t(STATUS_LABEL_KEYS[nextStatus]),
																									)}
																								</Menu.Item>
																							)}
																							{(prevStatus || nextStatus) && <Menu.Separator />}
																							<Menu.Item
																								closeOnClick
																								data-task-edit={task.id}
																								icon={<EditIcon />}
																								onClick={() => startEdit(task)}
																							>
																								{t("edit")}
																							</Menu.Item>
																							{isClosed && task.jjWorkspaceName && (
																								<Menu.Item
																									closeOnClick
																									data-task-cleanup-ws={task.id}
																									icon={<CallSplitIcon />}
																									onClick={() => handleCleanupWs(task)}
																								>
																									{t("cleanWorkspace")}
																								</Menu.Item>
																							)}
																							<Menu.Separator />
																							<Menu.Item
																								closeOnClick
																								className={styles.menuItemDanger}
																								data-task-remove={task.id}
																								icon={<DeleteIcon />}
																								onClick={() => handleRemove(task)}
																							>
																								{t("remove")}
																							</Menu.Item>
																						</Menu.Popup>
																					</Menu.Positioner>
																				</Menu.Portal>
																			</Menu.Root>
																		</div>
																	)}
																</div>
															)}
														</div>
													)}
												</li>
											);
										})}
									</ul>
								))}
							{!isCollapsed && doneSlice && (doneSlice.canExpand || doneSlice.canCollapse) && (
								<button
									type="button"
									className={styles.doneToggleBtn}
									aria-expanded={showAllDone}
									data-kanban-done-toggle=""
									onClick={() => setShowAllDone((prev) => !prev)}
								>
									{doneSlice.canExpand ? (
										<>
											<ExpandMoreIcon />
											<span>{t("showMoreDone", doneSlice.hiddenCount)}</span>
										</>
									) : (
										<>
											<ExpandLessIcon />
											<span>{t("showLessDone")}</span>
										</>
									)}
								</button>
							)}
						</section>
					);
				})}
			</div>
		</div>
	);
}

function GitMergeIcon() {
	return (
		<svg
			aria-hidden="true"
			fill="none"
			height="14"
			stroke="currentColor"
			strokeLinecap="round"
			strokeLinejoin="round"
			strokeWidth="2"
			viewBox="0 0 24 24"
			width="14"
		>
			<circle cx="18" cy="18" r="3" />
			<circle cx="6" cy="6" r="3" />
			<path d="M6 21V9a9 9 0 0 0 9 9" />
		</svg>
	);
}

function JjWorkspaceBadge({
	task,
	label,
	repoName,
	side,
	sessionParts,
}: {
	readonly task: Task;
	readonly label: string;
	readonly repoName: string | undefined;
	readonly side: ReturnType<typeof useSessionSide>;
	readonly sessionParts: readonly SessionPart[] | undefined;
}) {
	const name = task.jjWorkspaceName;
	if (!name) return null;
	const displayLabel = shortJjWorkspaceLabel(name, repoName);
	const opener = resolveJjWorkspaceDiffOpener(task, { side, sessionParts, navigate });
	if (!opener) {
		return (
			<span className={styles.jjWsStatic} title={task.jjWorkspacePath ?? name}>
				<CallSplitIcon />
				<span>{displayLabel}</span>
			</span>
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
			<span>{displayLabel}</span>
		</button>
	);
}
