// Pure helpers for ordering and capping the Done column (most recently completed first,
// fixed default visible count with expand/collapse toggle, zero global state).

/** Default number of Done cards shown before expanding. */
export const DEFAULT_VISIBLE_DONE = 3;

/** Minimal fields needed to sort Done tasks newest-completed first. */
export type DoneSortableTask = {
	readonly id: string;
	readonly status: string;
	readonly completedAt?: number | undefined;
	readonly updatedAt?: number | undefined;
	readonly createdAt?: number | undefined;
};

/** Completion timestamp used for sorting, falling back cleanly for legacy already-done tasks. */
export function doneTimestamp(task: DoneSortableTask): number {
	return task.completedAt ?? task.updatedAt ?? task.createdAt ?? 0;
}

/** Returns a new array of Done tasks ordered newest-completed first with deterministic tie-breaking. */
export function sortDoneTasks<T extends DoneSortableTask>(tasks: readonly T[]): T[] {
	return [...tasks].sort((a, b) => {
		const diff = doneTimestamp(b) - doneTimestamp(a);
		if (diff !== 0) return diff;
		const updDiff = (b.updatedAt ?? 0) - (a.updatedAt ?? 0);
		if (updDiff !== 0) return updDiff;
		const createdDiff = (b.createdAt ?? 0) - (a.createdAt ?? 0);
		if (createdDiff !== 0) return createdDiff;
		return a.id.localeCompare(b.id);
	});
}

export type DoneSliceResult<T> = {
	readonly visible: readonly T[];
	readonly hiddenCount: number;
	readonly totalCount: number;
	readonly canExpand: boolean;
	readonly canCollapse: boolean;
};

/**
 * Sorts and slices Done tasks for column rendering:
 * - Always orders most recently completed first.
 * - Keeps header `totalCount` accurate.
 * - When unfiltered and collapsed, caps visible cards to `limit` (default `DEFAULT_VISIBLE_DONE`).
 * - When an active search/filter is applied, shows all matching Done cards so hits aren't hidden.
 */
export function sliceDoneColumn<T extends DoneSortableTask>(
	doneTasks: readonly T[],
	{
		expanded,
		isFiltered,
		limit = DEFAULT_VISIBLE_DONE,
	}: {
		readonly expanded: boolean;
		readonly isFiltered: boolean;
		readonly limit?: number;
	},
): DoneSliceResult<T> {
	const sorted = sortDoneTasks(doneTasks);
	const totalCount = sorted.length;
	const exceedsLimit = totalCount > limit;

	if (isFiltered || expanded || !exceedsLimit) {
		return {
			visible: sorted,
			hiddenCount: 0,
			totalCount,
			canExpand: false,
			canCollapse: expanded && !isFiltered && exceedsLimit,
		};
	}

	const visible = sorted.slice(0, limit);
	return {
		visible,
		hiddenCount: totalCount - visible.length,
		totalCount,
		canExpand: true,
		canCollapse: false,
	};
}
