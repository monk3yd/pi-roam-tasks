// The Tasks app (`monk3yd.tasks.app`). At home (or at Pi, or a workspace with no specific list focused): lists every
// `monk3yd.tasks.list` the reader can open across workspaces/sessions with the place each belongs to, and offers
// "New task list" for anyone who may create one. When a specific task list is focused, renders the existing Kanban
// board component full-screen inside the app with a back link to all lists.

import { Button, ButtonLink, Container, EmptyState } from "@earendil-works/elanor-react";
import { mayMake, PI_WORKSPACE, type SelectionRow, type ThingId, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { CodingApp } from "@earendil-works/pi-roam/v1/coding";
import {
	AddIcon,
	AddThing,
	AppCannotShow,
	type AppProps,
	ChevronLeftIcon,
	ErrorLine,
	homePath,
	NotAvailable,
	TaskAltIcon,
	type ThingViewProps,
	TitleRow,
	useAction,
	useLinks,
	useMessages,
	useSelection,
	useSheet,
	useTargetNames,
	useThing,
	useWatch,
	useWorkspace,
	type ViewHost,
	ViewHostProvider,
} from "@earendil-works/pi-roam/v1/web";
import { TimeAgo } from "@earendil-works/pi-roam/v1/web/sessions";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import styles from "./app.module.css";
import { AllTaskLists, type TaskListId, TaskListKind, TasksApp } from "./contract.ts";
import { messages } from "./messages.ts";

const TASKS_READ = ["tasks", "repos", "inSession", "coordinatorAvailable"] as const;
const INFO = ["info"] as const;
const NEW = "new";
const LONG_MS = 4_000;

export type RenderTaskBoard = (held: ThingViewProps<typeof TaskListKind, typeof TASKS_READ>["held"]) => ReactNode;

export function TasksAppView({ path, focus, renderBoard }: AppProps & { readonly renderBoard: RenderTaskBoard }) {
	if (focus?.kind === "thing") {
		return (
			<FocusedTaskList
				key={`${focus.workspace}:${focus.thing}`}
				renderBoard={renderBoard}
				thing={focus.thing}
				workspace={focus.workspace}
			/>
		);
	}
	if (focus === null || focus.kind === "workspace") {
		const scope = focus?.kind === "workspace" && path.length > 1 ? focus.workspace : PI_WORKSPACE;
		return <TasksHome key={scope} scope={scope} />;
	}
	return (
		<Container className={styles.page}>
			<AppCannotShow app={TasksApp} target={focus} />
		</Container>
	);
}

function TasksHome({ scope }: { readonly scope: WorkspaceId }) {
	const { t } = useMessages(messages);
	const lists = useSelection(AllTaskLists, { workspace: scope });
	const pi = useWorkspace(PI_WORKSPACE, INFO);
	const piId = pi.kind === "ready" ? pi.held.data.info.workspace : undefined;
	const scopedWs = useWorkspace(scope === PI_WORKSPACE ? PI_WORKSPACE : scope, INFO);
	const makeSource = scope === PI_WORKSPACE ? pi : scopedWs;
	const makes = useWatch(makeSource.kind === "ready" ? makeSource.held.can.present?.makes : undefined);
	const makeIn =
		makeSource.kind === "ready" && makes !== undefined && mayMake(makes, TaskListKind)
			? makeSource.held.data.info.workspace
			: undefined;

	const parentIds = useMemo(
		() => (lists.kind === "ready" ? [...new Set(lists.rows.map((row) => row.parent))] : []),
		[lists],
	);
	const names = useTargetNames({ workspaces: parentIds });
	const pageLinks = useLinks();
	const tasksViewHost = useMemo<ViewHost>(
		() => ({
			open: (target, to) =>
				pageLinks.open(target, to === undefined && target.kind === "thing" ? { kind: "app", app: TasksApp } : to),
		}),
		[pageLinks],
	);
	const action = useAction();
	const sheet = useSheet();

	if (lists.kind === "loading") return <Loading />;
	if (lists.kind === "failed") {
		return (
			<Container className={styles.page}>
				<ErrorLine text={lists.error} />
			</Container>
		);
	}

	const unavailableAtHome = lists.kind === "unavailable";
	const rows = lists.kind === "ready" ? lists.rows : [];
	const title = scope !== PI_WORKSPACE && scopedWs.kind === "ready" ? scopedWs.held.data.info.name : t("allLists");

	return (
		<Container className={styles.page}>
			<div className={styles.home} data-tasks-home="">
				{scope !== PI_WORKSPACE ? (
					<a className={styles.barBack} data-tasks-all-link="" href={homePath([], TasksApp)}>
						<ChevronLeftIcon />
						<span>{t("allLists")}</span>
					</a>
				) : null}
				<TitleRow
					actions={
						makeIn === undefined ? null : (
							<Button
								data-tasks-make-new=""
								hierarchy="primary"
								iconStart={<AddIcon />}
								onClick={() => sheet.open(NEW)}
							>
								{t("newList")}
							</Button>
						)
					}
					level={2}
					name={title}
				/>
				{rows.length === 0 ? (
					<EmptyState.Root>
						<EmptyState.Body>
							<EmptyState.Copy>
								<EmptyState.Title level={3}>{t("noneLists")}</EmptyState.Title>
								<EmptyState.Description>
									{t(unavailableAtHome || makeIn === undefined ? "noneListsShared" : "noneListsText")}
								</EmptyState.Description>
							</EmptyState.Copy>
							{unavailableAtHome || makeIn === undefined ? (
								<EmptyState.Actions>
									<ButtonLink data-tasks-to-coding="" href={homePath([], CodingApp)}>
										{t("openCoding")}
									</ButtonLink>
								</EmptyState.Actions>
							) : null}
						</EmptyState.Body>
					</EmptyState.Root>
				) : (
					<div className={styles.group}>
						{rows.map((row) => {
							const parentName = row.parent === piId ? t("thisPi") : names.workspaces.get(row.parent)?.name;
							return <TaskListRow key={row.row} place={parentName} row={row} />;
						})}
					</div>
				)}
				{lists.kind === "ready" && lists.moreAfter ? (
					<Button
						hierarchy="tertiary"
						onClick={() => action.run((ctx) => lists.more(ctx))}
						pending={action.pending}
					>
						{t("more")}
					</Button>
				) : null}
				<ErrorLine text={action.error} />
			</div>
			{sheet.isOpen(NEW) && makeIn !== undefined ? (
				<ViewHostProvider value={tasksViewHost}>
					<AddThing
						onAdded={sheet.close}
						onClose={sheet.close}
						opens
						start={{ kind: TaskListKind.name }}
						workspace={makeIn}
					/>
				</ViewHostProvider>
			) : null}
		</Container>
	);
}

function TaskListRow({ row, place }: { readonly row: SelectionRow<ThingId>; readonly place: string | undefined }) {
	const links = useLinks();
	return (
		<a
			className={styles.row}
			data-tasks-list-row={row.row}
			href={links.href({ kind: "thing", workspace: row.parent, thing: row.row }, { kind: "app", app: TasksApp })}
		>
			<span className={styles.mark}>
				<TaskAltIcon />
			</span>
			<span className={styles.words}>
				<span className={styles.name}>{row.name}</span>
				{place === undefined ? null : <span className={styles.line}>{place}</span>}
			</span>
			<TimeAgo at={row.touchedAt} className={styles.time} />
		</a>
	);
}

function FocusedTaskList({
	workspace,
	thing,
	renderBoard,
}: {
	readonly workspace: WorkspaceId;
	readonly thing: ThingId;
	readonly renderBoard: RenderTaskBoard;
}) {
	const { t } = useMessages(messages);
	const links = useLinks();
	const names = useTargetNames({ workspaces: [workspace], things: [thing] });
	const pi = useWorkspace(PI_WORKSPACE, INFO);
	const piId = pi.kind === "ready" ? pi.held.data.info.workspace : undefined;
	const meta = names.things.get(thing);
	const notTaskList = meta !== undefined && meta.kind !== TaskListKind.name;
	const hold = useThing(TaskListKind, workspace, notTaskList ? undefined : (thing as TaskListId), TASKS_READ);

	if (notTaskList) {
		return (
			<Container className={styles.page}>
				<AppCannotShow app={TasksApp} target={{ kind: "thing", workspace, thing }} />
			</Container>
		);
	}

	const listName = meta?.name ?? t("kindTitle");
	const placeName = workspace === piId ? t("thisPi") : names.workspaces.get(workspace)?.name;

	return (
		<div className={styles.screen} data-tasks-app-board="">
			<header className={styles.bar}>
				<div className={styles.barStart}>
					<a className={styles.barBack} data-tasks-all-link="" href={homePath([], TasksApp)}>
						<ChevronLeftIcon />
						<span>{t("allLists")}</span>
					</a>
					<span className={styles.barName}>{listName}</span>
					{placeName === undefined ? null : <span className={styles.barPlace}>{placeName}</span>}
				</div>
				<a
					className={styles.barAction}
					data-tasks-open-place=""
					href={links.href({ kind: "workspace", workspace }, { kind: "default" })}
				>
					{t("openInPlace")}
				</a>
			</header>
			<div className={styles.boardFrame}>
				{hold.kind === "loading" ? (
					<Loading />
				) : hold.kind === "unavailable" ? (
					<NotAvailable />
				) : hold.kind === "failed" ? (
					<Container className={styles.page}>
						<ErrorLine text={hold.error} />
					</Container>
				) : (
					renderBoard(hold.held)
				)}
			</div>
		</div>
	);
}

function Loading() {
	const { t } = useMessages(messages);
	const [long, setLong] = useState(false);
	useEffect(() => {
		const timer = setTimeout(() => setLong(true), LONG_MS);
		return () => clearTimeout(timer);
	}, []);
	return long ? (
		<output className={styles.quiet} data-tasks-loading="">
			{t("loadingLong")}
		</output>
	) : null;
}
