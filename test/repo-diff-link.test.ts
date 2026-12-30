import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import type { SessionPart, SessionSide } from "@earendil-works/pi-roam/v1/web/transcript";
import {
	buildSessionSideArrivalPath,
	encodeRepoDiffsPiece,
	findRepoDiffsPart,
	REPO_DIFFS_PART_ID,
	resolveJjWorkspaceDiffOpener,
	shortJjWorkspaceLabel,
} from "../repo-diff-link.ts";

const SESSION = "01900000-0000-7000-8000-0000000000aa" as SessionId;
const WS_PATH = "/home/monk3yd/drive/demo-ws-review-task";

function makeRepoDiffsPart(pieceOf: (value: unknown) => readonly string[]): SessionPart {
	return {
		slot: "side",
		part: REPO_DIFFS_PART_ID,
		title: { key: "paneTitle", text: "Repo diffs" },
		icon: () => null,
		component: () => null,
		pieceOf,
		placement: "beside",
		opens: "menu",
		tabs: "one",
		tabTitle: () => undefined,
		keepMounted: true,
	} as unknown as SessionPart;
}

const VALID_JJ_PART = makeRepoDiffsPart((value) => {
	const v = value as { cwd?: string } | undefined;
	if (!v?.cwd?.startsWith("/")) return [];
	return ["~cwd", ...v.cwd.split("/").filter(Boolean)];
});

const OLD_JJ_PART = makeRepoDiffsPart((value) => (typeof value === "string" ? [value] : ["[object Object]"]));

const THROWING_JJ_PART = makeRepoDiffsPart(() => {
	throw new Error("incompatible pieceOf");
});

describe("repo-diff-link", () => {
	it("finds monk3yd.jj Repo diffs part only when registered in SessionParts", () => {
		assert.equal(findRepoDiffsPart(undefined), undefined);
		assert.equal(findRepoDiffsPart([]), undefined);
		assert.equal(findRepoDiffsPart([VALID_JJ_PART])?.part, REPO_DIFFS_PART_ID);
	});

	it("validates pieceOf output against ~cwd routes and guards against older/broken plugins", () => {
		const validSide = findRepoDiffsPart([VALID_JJ_PART])!;
		assert.deepEqual(encodeRepoDiffsPiece(validSide, WS_PATH), [
			"~cwd",
			"home",
			"monk3yd",
			"drive",
			"demo-ws-review-task",
		]);
		assert.equal(encodeRepoDiffsPiece(validSide, "relative/path"), undefined);
		assert.equal(encodeRepoDiffsPiece(validSide, "   "), undefined);

		const oldSide = findRepoDiffsPart([OLD_JJ_PART])!;
		assert.equal(encodeRepoDiffsPiece(oldSide, WS_PATH), undefined);

		const throwingSide = findRepoDiffsPart([THROWING_JJ_PART])!;
		assert.equal(encodeRepoDiffsPiece(throwingSide, WS_PATH), undefined);
	});

	it("builds a canonical Pi Roam arrival path for the session Coding view", () => {
		const url = buildSessionSideArrivalPath(SESSION, REPO_DIFFS_PART_ID, [
			"~cwd",
			"home",
			"monk3yd",
			"drive",
			"demo-ws-review-task",
		]);
		assert.equal(
			url,
			`/at/w/${SESSION}/-/~side/monk3yd.jj.repo-diffs/~cwd/home/monk3yd/drive/demo-ws-review-task?app=pi.coding.app`,
		);
	});

	it("opens the Repo diffs side pane in place when inside a session", () => {
		const calls: Array<{ part: string; value: unknown; options: unknown }> = [];
		const side: SessionSide = {
			area: "area-1",
			open(target: unknown, value?: unknown, options?: unknown) {
				calls.push({ part: (target as { part: string }).part, value, options });
			},
		} as unknown as SessionSide;

		const opener = resolveJjWorkspaceDiffOpener(
			{ jjWorkspaceName: "demo-ws-review-task", jjWorkspacePath: WS_PATH, sessionId: SESSION },
			{ side, sessionParts: [VALID_JJ_PART] },
		);
		assert.ok(opener);
		assert.equal(opener(), "side");
		assert.deepEqual(calls, [{ part: REPO_DIFFS_PART_ID, value: { cwd: WS_PATH }, options: { focus: true } }]);
	});

	it("navigates to the task session Repo diffs side pane when outside a session (TasksApp)", () => {
		const visited: string[] = [];
		const opener = resolveJjWorkspaceDiffOpener(
			{ jjWorkspaceName: "demo-ws-review-task", jjWorkspacePath: WS_PATH, sessionId: SESSION },
			{ side: undefined, sessionParts: [VALID_JJ_PART], navigate: (path) => visited.push(path) },
		);
		assert.ok(opener);
		assert.equal(opener(), "navigate");
		assert.deepEqual(visited, [
			`/at/w/${SESSION}/-/~side/monk3yd.jj.repo-diffs/~cwd/home/monk3yd/drive/demo-ws-review-task?app=pi.coding.app`,
		]);
	});

	it("falls back gracefully without throwing when unavailable or missing workspace/session", () => {
		const side = { area: "a", open: () => {} } as unknown as SessionSide;

		// monk3yd.jj not loaded in this instance
		assert.equal(
			resolveJjWorkspaceDiffOpener(
				{ jjWorkspaceName: "demo-ws-review-task", jjWorkspacePath: WS_PATH, sessionId: SESSION },
				{ side, sessionParts: [] },
			),
			undefined,
		);

		// older monk3yd.jj without ~cwd route support
		assert.equal(
			resolveJjWorkspaceDiffOpener(
				{ jjWorkspaceName: "demo-ws-review-task", jjWorkspacePath: WS_PATH, sessionId: SESSION },
				{ side, sessionParts: [OLD_JJ_PART] },
			),
			undefined,
		);

		// missing jjWorkspacePath
		assert.equal(
			resolveJjWorkspaceDiffOpener(
				{ jjWorkspaceName: "demo-ws-review-task", jjWorkspacePath: undefined, sessionId: SESSION },
				{ side, sessionParts: [VALID_JJ_PART] },
			),
			undefined,
		);

		// outside a session and no task sessionId
		assert.equal(
			resolveJjWorkspaceDiffOpener(
				{ jjWorkspaceName: "demo-ws-review-task", jjWorkspacePath: WS_PATH, sessionId: undefined },
				{ side: undefined, sessionParts: [VALID_JJ_PART], navigate: () => {} },
			),
			undefined,
		);
	});

	it("preserves multi-instance isolation across independent SessionParts registries", () => {
		const side = { area: "a", open: () => {} } as unknown as SessionSide;
		const task = { jjWorkspaceName: "demo-ws-review-task", jjWorkspacePath: WS_PATH, sessionId: SESSION };

		const instanceWithJj = resolveJjWorkspaceDiffOpener(task, { side, sessionParts: [VALID_JJ_PART] });
		const instanceWithoutJj = resolveJjWorkspaceDiffOpener(task, { side, sessionParts: [] });

		assert.ok(instanceWithJj);
		assert.equal(instanceWithoutJj, undefined);
	});

	it("shortens colocated sibling jj workspace names without losing the meaningful slug", () => {
		assert.equal(
			shortJjWorkspaceLabel("comexsoft-ecs-ws-retry-backoff-a8b9c1", "comexsoft-ecs"),
			"retry-backoff-a8b9c1",
		);
		assert.equal(shortJjWorkspaceLabel("pi-roam-tasks-ws-merge-signal"), "merge-signal");
		assert.equal(shortJjWorkspaceLabel("custom-workspace"), "custom-workspace");
		assert.equal(shortJjWorkspaceLabel("nixconf-ws-", "nixconf"), "nixconf-ws-");
		assert.equal(shortJjWorkspaceLabel("  pi-roam-tasks-ws-card-ux  "), "card-ux");
	});
});
