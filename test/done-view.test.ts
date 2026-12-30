import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	DEFAULT_VISIBLE_DONE,
	type DoneSortableTask,
	doneTimestamp,
	sliceDoneColumn,
	sortDoneTasks,
} from "../done-view.ts";

function makeDone(id: string, overrides: Partial<DoneSortableTask> = {}): DoneSortableTask {
	return {
		id,
		status: "done",
		...overrides,
	};
}

describe("done-view", () => {
	it("resolves completion timestamp with legacy fallback to updatedAt then createdAt", () => {
		assert.equal(doneTimestamp(makeDone("a", { completedAt: 300, updatedAt: 400, createdAt: 100 })), 300);
		assert.equal(doneTimestamp(makeDone("b", { updatedAt: 250, createdAt: 100 })), 250);
		assert.equal(doneTimestamp(makeDone("c", { createdAt: 150 })), 150);
		assert.equal(doneTimestamp(makeDone("d")), 0);
	});

	it("sorts Done cards newest-completed first with deterministic tie-breaking and without mutating input", () => {
		const input = [
			makeDone("legacy-old", { updatedAt: 100, createdAt: 50 }),
			makeDone("done-newest", { completedAt: 500, updatedAt: 500, createdAt: 10 }),
			makeDone("legacy-mid", { updatedAt: 300, createdAt: 20 }),
			makeDone("tie-b", { completedAt: 400, updatedAt: 400, createdAt: 100 }),
			makeDone("tie-a", { completedAt: 400, updatedAt: 400, createdAt: 100 }),
			makeDone("tie-newer-upd", { completedAt: 400, updatedAt: 450, createdAt: 90 }),
		];
		const originalOrder = input.map((t) => t.id);

		const sorted = sortDoneTasks(input);
		assert.deepEqual(
			sorted.map((t) => t.id),
			["done-newest", "tie-newer-upd", "tie-a", "tie-b", "legacy-mid", "legacy-old"],
		);
		assert.deepEqual(
			input.map((t) => t.id),
			originalOrder,
		);
	});

	it("caps visible Done cards at DEFAULT_VISIBLE_DONE (5) when unfiltered and collapsed", () => {
		assert.equal(DEFAULT_VISIBLE_DONE, 5);
		const tasks = Array.from({ length: 8 }, (_, idx) => makeDone(`t-${idx + 1}`, { completedAt: (idx + 1) * 100 }));

		const collapsed = sliceDoneColumn(tasks, { expanded: false, isFiltered: false });
		assert.equal(collapsed.totalCount, 8);
		assert.equal(collapsed.hiddenCount, 3);
		assert.equal(collapsed.canExpand, true);
		assert.equal(collapsed.canCollapse, false);
		assert.deepEqual(
			collapsed.visible.map((t) => t.id),
			["t-8", "t-7", "t-6", "t-5", "t-4"],
		);

		const expanded = sliceDoneColumn(tasks, { expanded: true, isFiltered: false });
		assert.equal(expanded.totalCount, 8);
		assert.equal(expanded.hiddenCount, 0);
		assert.equal(expanded.canExpand, false);
		assert.equal(expanded.canCollapse, true);
		assert.deepEqual(
			expanded.visible.map((t) => t.id),
			["t-8", "t-7", "t-6", "t-5", "t-4", "t-3", "t-2", "t-1"],
		);
	});

	it("hides expand/collapse toggle when Done count is within default cap", () => {
		const five = Array.from({ length: 5 }, (_, idx) => makeDone(`t-${idx + 1}`, { completedAt: idx + 1 }));
		const result = sliceDoneColumn(five, { expanded: false, isFiltered: false });
		assert.equal(result.totalCount, 5);
		assert.equal(result.visible.length, 5);
		assert.equal(result.hiddenCount, 0);
		assert.equal(result.canExpand, false);
		assert.equal(result.canCollapse, false);

		const expandedFive = sliceDoneColumn(five, { expanded: true, isFiltered: false });
		assert.equal(expandedFive.canCollapse, false);
	});

	it("shows all matching Done cards without hiding hits when a search or filter is active", () => {
		const tasks = Array.from({ length: 8 }, (_, idx) => makeDone(`t-${idx + 1}`, { completedAt: (idx + 1) * 100 }));
		const filtered = sliceDoneColumn(tasks, { expanded: false, isFiltered: true });
		assert.equal(filtered.totalCount, 8);
		assert.equal(filtered.visible.length, 8);
		assert.equal(filtered.hiddenCount, 0);
		assert.equal(filtered.canExpand, false);
		assert.equal(filtered.canCollapse, false);
	});
});
