import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import {
	canOfferMergeSignal,
	dispatchConfirmedMerge,
	formatMergeOrderPrompt,
	type MergeSignalTask,
	shortSessionId,
} from "../merge-signal.ts";

const SESSION = "01900000-0000-7000-8000-0000000000cc" as SessionId;

const REVIEW_TASK: MergeSignalTask = {
	id: "task-1",
	title: "Add merge signal",
	status: "review",
	sessionId: SESSION,
	targetRepo: "/home/monk3yd/drive/demo",
	jjWorkspaceName: "demo-ws-merge-signal",
	jjWorkspacePath: "/home/monk3yd/drive/demo-ws-merge-signal",
};

describe("merge-signal", () => {
	it("shows Approve & merge only for tasks in review with a linked sessionId", () => {
		assert.equal(canOfferMergeSignal(REVIEW_TASK), true);
		assert.equal(canOfferMergeSignal({ ...REVIEW_TASK, status: "todo" }), false);
		assert.equal(canOfferMergeSignal({ ...REVIEW_TASK, status: "in_progress" }), false);
		assert.equal(canOfferMergeSignal({ ...REVIEW_TASK, status: "blocked" }), false);
		assert.equal(canOfferMergeSignal({ ...REVIEW_TASK, status: "done" }), false);
		assert.equal(canOfferMergeSignal({ ...REVIEW_TASK, status: "abandoned" }), false);
		assert.equal(canOfferMergeSignal({ ...REVIEW_TASK, sessionId: undefined }), false);
		assert.equal(canOfferMergeSignal({ ...REVIEW_TASK, sessionId: "   " as SessionId }), false);
	});

	it("formats a structured merge-order prompt including jj workspace cleanup when present", () => {
		const withWs = formatMergeOrderPrompt({ listId: "list-1", listName: "Roadmap", task: REVIEW_TASK });
		assert.match(withWs, /Add merge signal/);
		assert.match(withWs, /list: `list-1`/);
		assert.match(withWs, /task: `task-1`/);
		assert.match(withWs, /CI checks are green/);
		assert.match(withWs, /STOP and report back immediately/);
		assert.match(withWs, /squash-merge/i);
		assert.match(withWs, /deleting the remote branch/i);
		assert.match(withWs, /Sync local `main`/);
		assert.match(withWs, /demo-ws-merge-signal/);
		assert.match(withWs, /jj workspace remove --no-pager demo-ws-merge-signal/);
		assert.match(withWs, /status: "done"/);
		assert.match(withWs, /merge commit SHA/i);

		const noWs = formatMergeOrderPrompt({
			listId: "list-1",
			listName: "Roadmap",
			task: { id: "task-2", title: "Plain fix", status: "review", sessionId: SESSION },
		});
		assert.match(noWs, /squash-merge/i);
		assert.doesNotMatch(noWs, /jj workspace remove/);
	});

	it("guards dispatch until the exact task is explicitly confirmed", async () => {
		const sent: SessionId[] = [];
		const send = async (sid: SessionId) => {
			sent.push(sid);
		};

		// No confirmation or wrong task id
		assert.equal(await dispatchConfirmedMerge(null, REVIEW_TASK, send), "blocked");
		assert.equal(await dispatchConfirmedMerge("other-task", REVIEW_TASK, send), "blocked");

		// Not in review or missing session even if confirmed
		assert.equal(await dispatchConfirmedMerge("task-1", { ...REVIEW_TASK, status: "in_progress" }, send), "blocked");
		assert.equal(await dispatchConfirmedMerge("task-1", { ...REVIEW_TASK, sessionId: undefined }, send), "blocked");
		assert.deepEqual(sent, []);

		// Explicitly confirmed valid review task dispatches to exact sessionId
		assert.equal(await dispatchConfirmedMerge("task-1", REVIEW_TASK, send), "sent");
		assert.deepEqual(sent, [SESSION]);
	});

	it("shortens long session ids for compact confirmation display", () => {
		assert.equal(shortSessionId(SESSION), "01900000");
		assert.equal(shortSessionId("short-id"), "short-id");
	});

	it("renders Approve PR & merge as an icon-only button with tooltip/aria-label and alertdialog confirm", () => {
		const webSrc = readFileSync(new URL("../web.tsx", import.meta.url), "utf8");
		const messagesSrc = readFileSync(new URL("../messages.ts", import.meta.url), "utf8");
		assert.match(messagesSrc, /approveMerge:\s*"Approve PR & merge"/);
		assert.match(messagesSrc, /approveMergeSent:\s*"Merge order sent"/);

		const triggerStart = webSrc.indexOf("data-task-merge-button={task.id}");
		assert.ok(triggerStart > 0, "expected merge trigger button");
		const triggerSlice = webSrc.slice(Math.max(0, triggerStart - 900), triggerStart + 1200);
		assert.match(triggerSlice, /<IconButton/);
		assert.match(triggerSlice, /aria-label=\{\s*mergeSent\s*\?\s*t\("approveMergeSent"\)\s*:\s*t\("approveMerge"\)/);
		assert.match(triggerSlice, /title=\{\s*mergeSent\s*\?\s*t\("approveMergeSent"\)\s*:\s*t\("approveMerge"\)/);
		assert.match(triggerSlice, /<GitMergeIcon \/>/);
		assert.match(triggerSlice, /<CheckIcon \/>/);
		assert.doesNotMatch(triggerSlice, />\{t\("approveMerge"\)\}</);
		assert.doesNotMatch(webSrc, /styles\.reviewBar/);
		assert.match(webSrc, /role="alertdialog"[\s\S]{0,200}data-task-merge-confirm=\{task\.id\}/);
	});
});
