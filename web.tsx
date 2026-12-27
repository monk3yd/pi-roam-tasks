// The tasks plugin on the page: registers the Task list kind, a 3-column Kanban view (To do / In progress / Done)
// with drag-and-drop, inline editing, and agent delegation, plus the Coding sidebar button, mention support, and
// translations.

import { Button, Chip, IconButton, Input, SegmentedControl, Text, TextArea } from "@earendil-works/elanor-react";
import { defineFacet, Translations, uuidv7, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { CodingApp } from "@earendil-works/pi-roam/v1/coding";
import {
	AddIcon,
	ChevronLeftIcon,
	ChevronRightIcon,
	DeleteIcon,
	EditIcon,
	ErrorLine,
	ExpandLessIcon,
	ExpandMoreIcon,
	SmartToyIcon,
	TaskAltIcon,
	type ThingViewProps,
	thingPage,
	useAction,
	useLinks,
	useMessages,
	useThings,
} from "@earendil-works/pi-roam/v1/web";
import { CodingRailRows, CodingRailSections } from "@earendil-works/pi-roam/v1/web/coding";
import { thingMention } from "@earendil-works/pi-roam/v1/web/mentions";
import { type DragEvent, type FormEvent, type KeyboardEvent, useState } from "react";
import { type Task, type TaskId, TaskListKind, TaskListView, type TaskStatus } from "./contract.ts";
import { messages } from "./messages.ts";
import { tasksPlugin } from "./plugin.ts";
import styles from "./tasks.module.css";

const TASKS_READ = ["tasks"] as const;
const HUB_QUERY = { kind: TaskListKind } as const;

const COLUMNS: readonly {
	readonly status: TaskStatus;
	readonly labelKey: "statusTodo" | "statusInProgress" | "statusDone";
	readonly semantic: "neutral" | "warning" | "positive";
}[] = [
	{ status: "todo", labelKey: "statusTodo", semantic: "neutral" },
	{ status: "in_progress", labelKey: "statusInProgress", semantic: "warning" },
	{ status: "done", labelKey: "statusDone", semantic: "positive" },
];

const STATUS_ORDER: readonly TaskStatus[] = ["todo", "in_progress", "done"];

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

	// Placed in the Coding rail header at order 5: right below Search (2), Routines (3), and Feed (4).
	self.contribute(CodingRailSections, [
		{
			slot: "header",
			part: tasksPlugin.id("rail-button"),
			order: 5,
			component: TasksRailButton,
		},
	]);

	// Hide the seeded Tasks thing row from the root list so "Tasks" is not duplicated below the rail header.
	self.contribute(CodingRailRows, [
		{
			kind: TaskListKind.name,
			icon: () => <span data-tasks-dup-row="" />,
		},
	]);

	thingMention(self, TaskListKind, { title: messages.message("kindTitle"), icon: TaskAltIcon });
	self.contribute(Translations, messages.translations);
});

function TasksRailButton({ root }: { readonly root: WorkspaceId }) {
	const lists = useThings(root, HUB_QUERY);
	const links = useLinks();
	const { t } = useMessages(messages);
	const list = lists.kind === "ready" ? lists.rows[0] : undefined;

	return (
		<Button
			className={styles.railBtn}
			data-tasks-rail-button=""
			disabled={list === undefined}
			hierarchy="tertiary"
			iconStart={<TaskAltIcon />}
			onClick={() => {
				if (list === undefined) return;
				links.open({ kind: "thing", workspace: root, thing: list.thing }, { kind: "app", app: CodingApp });
			}}
		>
			<span className={styles.railLabel}>{t("railButton")}</span>
		</Button>
	);
}

function TaskListScreen({ held }: ThingViewProps<typeof TaskListKind, typeof TASKS_READ>) {
	const { tasks } = held.data;
	const write = held.can.write;
	const action = useAction(held);
	const { t } = useMessages(messages);

	const [title, setTitle] = useState("");
	const [notes, setNotes] = useState("");
	const [showNotes, setShowNotes] = useState(false);
	const [delegatingId, setDelegatingId] = useState<string | null>(null);
	const [editingId, setEditingId] = useState<string | null>(null);
	const [editTitle, setEditTitle] = useState("");
	const [editNotes, setEditNotes] = useState("");
	const [editStatus, setEditStatus] = useState<TaskStatus>("todo");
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

	const openCount = tasks.filter((item) => item.status !== "done").length;
	const doneCount = tasks.length - openCount;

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
					...(trimmedNotes.length > 0 ? { notes: trimmedNotes } : {}),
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
			await action.run((ctx) => write.delegate({ id: task.id, requestId: uuidv7() }, ctx));
		} finally {
			setDelegatingId(null);
		}
	}

	function handleRemove(task: Task) {
		if (write === undefined) return;
		if (editingId === task.id) setEditingId(null);
		void action.run((ctx) => write.remove({ id: task.id }, ctx));
	}

	function startEdit(task: Task) {
		setEditingId(task.id);
		setEditTitle(task.title);
		setEditNotes(task.notes ?? "");
		setEditStatus(task.status);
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
				{COLUMNS.map((col) => {
					const columnTasks = tasks.filter((item) => item.status === col.status);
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
											const isDelegating = delegatingId === task.id;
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
																<SegmentedControl.Root
																	density="compact"
																	value={[editStatus]}
																	onValueChange={(next) => {
																		const picked = next[0] as TaskStatus | undefined;
																		if (picked) setEditStatus(picked);
																	}}
																>
																	<SegmentedControl.Item value="todo">
																		{t("statusTodo")}
																	</SegmentedControl.Item>
																	<SegmentedControl.Item value="in_progress">
																		{t("statusInProgress")}
																	</SegmentedControl.Item>
																	<SegmentedControl.Item value="done">
																		{t("statusDone")}
																	</SegmentedControl.Item>
																</SegmentedControl.Root>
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
																	{task.assignee && (
																		<Chip.Root variant="outline" density="compact">
																			<Chip.Label>@{task.assignee}</Chip.Label>
																		</Chip.Root>
																	)}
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
																		{!isDone && (
																			<Button
																				type="button"
																				hierarchy="tertiary"
																				density="compact"
																				data-task-delegate={task.id}
																				disabled={action.pending}
																				pending={isDelegating}
																				onClick={() => void handleDelegate(task)}
																			>
																				<SmartToyIcon />
																				{isDelegating ? t("delegating") : t("delegate")}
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
