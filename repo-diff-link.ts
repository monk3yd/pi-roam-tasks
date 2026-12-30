// Decoupled cross-plugin helper linking a task card's `jj` workspace badge to `monk3yd.jj`'s
// read-only Repo diffs side pane, without adding a hard dependency between plugins or using
// process-global state.

import type { SessionId } from "@earendil-works/pi-roam/v1";
import { CodingApp } from "@earendil-works/pi-roam/v1/coding";
import type { SessionPart, SessionSide } from "@earendil-works/pi-roam/v1/web/transcript";

/** The `monk3yd.jj` Repo diffs side pane id (matched via Pi Roam's per-host `SessionParts` registry). */
export const REPO_DIFFS_PART_ID = "monk3yd.jj.repo-diffs";

/**
 * Produces a concise display slug for a colocated sibling jj workspace badge while keeping
 * the full workspace name & path in `title` / `aria-label` tooltips.
 * Examples:
 * - `("comexsoft-ecs-ws-retry-backoff-a8b9c1", "comexsoft-ecs")` → `"retry-backoff-a8b9c1"`
 * - `("pi-roam-tasks-ws-merge-signal")` → `"merge-signal"`
 * - `("custom-workspace")` → `"custom-workspace"`
 */
export function shortJjWorkspaceLabel(workspaceName: string, repoName?: string | undefined): string {
	const name = workspaceName.trim();
	if (name.length === 0) return name;
	const repo = repoName?.trim();
	if (repo) {
		const prefix = `${repo}-ws-`;
		if (name.startsWith(prefix) && name.length > prefix.length) {
			return name.slice(prefix.length);
		}
	}
	const wsIdx = name.indexOf("-ws-");
	if (wsIdx > 0 && wsIdx + 4 < name.length) {
		return name.slice(wsIdx + 4);
	}
	return name;
}

/** Prefix segment that `monk3yd.jj`'s `repoDiffsRoute` uses for a pre-selected repo/workspace path. */
const CWD_SEGMENT = "~cwd";

/** Minimum shape of a task's jj workspace metadata needed to link to Repo diffs. */
export type JjWorkspaceLinkTask = {
	readonly jjWorkspaceName?: string | undefined;
	readonly jjWorkspacePath?: string | undefined;
	readonly sessionId?: SessionId | undefined;
};

/** Finds `monk3yd.jj`'s Repo diffs side pane registration, if loaded in this instance's `SessionParts`. */
export function findRepoDiffsPart(
	parts: readonly SessionPart[] | undefined,
): Extract<SessionPart, { readonly slot: "side" }> | undefined {
	if (!parts) return undefined;
	return parts.find(
		(part): part is Extract<SessionPart, { readonly slot: "side" }> =>
			part.slot === "side" && part.part === REPO_DIFFS_PART_ID,
	);
}

/** Validates that the registered `Repo diffs` side part encodes `{ cwd }` into a safe `~cwd` route piece. */
export function encodeRepoDiffsPiece(
	part: Extract<SessionPart, { readonly slot: "side" }>,
	cwd: string,
): readonly string[] | undefined {
	const trimmed = cwd.trim();
	if (trimmed === "") return undefined;
	let piece: readonly string[];
	try {
		piece = part.pieceOf({ cwd: trimmed });
	} catch {
		return undefined;
	}
	if (!Array.isArray(piece) || piece.length < 2) return undefined;
	if (piece[0] !== CWD_SEGMENT) return undefined;
	if (piece.some((seg) => typeof seg !== "string" || seg === "" || seg === "." || seg === "..")) return undefined;
	return piece;
}

/** Builds a Pi Roam arrival address opening `partId` at `piece` in `sessionId`'s Coding view. */
export function buildSessionSideArrivalPath(sessionId: SessionId, partId: string, piece: readonly string[]): string {
	const encoded = ["~side", partId, ...piece].map((seg) => encodeURIComponent(seg).replaceAll("%3A", ":")).join("/");
	const app = encodeURIComponent(CodingApp);
	return `/at/w/${encodeURIComponent(sessionId)}/-/${encoded}?app=${app}`;
}

export type OpenJjWorkspaceDiffResult = "side" | "navigate";

export type OpenJjWorkspaceDiffDeps = {
	readonly side: SessionSide | undefined;
	readonly sessionParts: readonly SessionPart[] | undefined;
	readonly navigate?: (path: string) => void;
};

/**
 * Resolves a click handler that opens `monk3yd.jj`'s Repo diffs pane pre-selected to `task.jjWorkspacePath`:
 * - Inside a session (`side` present) with `monk3yd.jj` loaded and supporting `~cwd`: opens the side pane in place.
 * - Outside a session (e.g. `TasksApp`) with `task.sessionId` and `monk3yd.jj` loaded: navigates to that session's Repo diffs pane.
 * - Otherwise returns `undefined` so callers render a graceful non-interactive badge.
 */
export function resolveJjWorkspaceDiffOpener(
	task: JjWorkspaceLinkTask,
	deps: OpenJjWorkspaceDiffDeps,
): (() => OpenJjWorkspaceDiffResult) | undefined {
	const wsPath = task.jjWorkspacePath?.trim();
	if (!wsPath) return undefined;
	const part = findRepoDiffsPart(deps.sessionParts);
	if (!part) return undefined;
	const piece = encodeRepoDiffsPiece(part, wsPath);
	if (!piece) return undefined;

	if (deps.side !== undefined) {
		const side = deps.side;
		return () => {
			side.open({ part: REPO_DIFFS_PART_ID }, { cwd: wsPath }, { focus: true });
			return "side";
		};
	}

	if (task.sessionId !== undefined && deps.navigate !== undefined) {
		const path = buildSessionSideArrivalPath(task.sessionId, REPO_DIFFS_PART_ID, piece);
		const nav = deps.navigate;
		return () => {
			nav(path);
			return "navigate";
		};
	}

	return undefined;
}
