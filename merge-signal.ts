// Pure helpers for the deliberate "Approve PR & Merge" signal on task cards in Review:
// visibility guard, structured merge-order prompt, and confirmation-state guard.

import type { SessionId } from "@earendil-works/pi-roam/v1";

/** Minimal task fields inspected by the Approve PR & Merge signal. */
export type MergeSignalTask = {
	readonly id: string;
	readonly title: string;
	readonly status: string;
	readonly sessionId?: SessionId | undefined;
	readonly targetRepo?: string | undefined;
	readonly jjWorkspaceName?: string | undefined;
	readonly jjWorkspacePath?: string | undefined;
};

/** Shows the Approve PR & Merge action only for tasks in `review` with a linked session/thread. */
export function canOfferMergeSignal(task: MergeSignalTask): boolean {
	return task.status === "review" && typeof task.sessionId === "string" && task.sessionId.trim().length > 0;
}

/** Short display label for a session/thread id (full id stays in `title`). */
export function shortSessionId(sessionId: string): string {
	return sessionId.length <= 12 ? sessionId : sessionId.slice(0, 8);
}

/** Builds the structured merge-order message sent to a task's linked session/thread. */
export function formatMergeOrderPrompt({
	listId,
	listName,
	task,
}: {
	readonly listId: string;
	readonly listName: string;
	readonly task: MergeSignalTask;
}): string {
	const lines = [
		`Human review approved — please approve the PR and merge this task from "${listName}" (list: \`${listId}\`, task: \`${task.id}\`):`,
		"",
		`**${task.title}**`,
	];
	if (task.targetRepo) lines.push(`Target repo: \`${task.targetRepo}\``);
	if (task.jjWorkspacePath && task.jjWorkspaceName) {
		lines.push(`Linked jj workspace: \`${task.jjWorkspacePath}\` (name: \`${task.jjWorkspaceName}\`)`);
	} else if (task.jjWorkspaceName) {
		lines.push(`Linked jj workspace: \`${task.jjWorkspaceName}\``);
	}
	lines.push("", "Merge checklist (follow in order):");
	lines.push(
		"1. Verify CI checks are green and there are no merge conflicts. **STOP and report back immediately** if CI is failing, checks are pending/missing, or there are conflicts — do NOT force-merge.",
	);
	lines.push("2. Approve the PR and squash-merge it, deleting the remote branch on merge.");
	lines.push("3. Sync local `main` in the base repository (fast-forward only; do not overwrite uncommitted changes).");
	if (task.jjWorkspaceName) {
		lines.push(
			`4. Confirm the linked colocated jj workspace has no uncommitted changes, then remove it cleanly with \`jj workspace remove --no-pager ${task.jjWorkspaceName}\` (never run \`git worktree\` in a jj repo).`,
		);
		lines.push(
			`5. Mark the task \`done\` by calling \`monk3yd__tasks__list__update\` with \`{ list: "${listId}", id: "${task.id}", status: "done" }\` and note the merge commit SHA.`,
		);
	} else {
		lines.push(
			`4. Mark the task \`done\` by calling \`monk3yd__tasks__list__update\` with \`{ list: "${listId}", id: "${task.id}", status: "done" }\` and note the merge commit SHA.`,
		);
	}
	return lines.join("\n");
}

/**
 * Confirmation guard: ensures an irreversible merge order is only dispatched when the user
 * explicitly confirmed that exact task (preventing accidental single-click sends).
 */
export async function dispatchConfirmedMerge(
	confirmingTaskId: string | null,
	task: MergeSignalTask,
	send: (sessionId: SessionId) => Promise<void>,
): Promise<"sent" | "blocked"> {
	if (confirmingTaskId !== task.id) return "blocked";
	if (!canOfferMergeSignal(task) || !task.sessionId) return "blocked";
	await send(task.sessionId);
	return "sent";
}
