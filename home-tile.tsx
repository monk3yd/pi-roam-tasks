// The app's tile on Home: it opens the Tasks app at its home view (all task lists and New task list).

import { homePath, useMessages } from "@earendil-works/pi-roam/v1/web";
import type { HomeTileProps, PixelGlyph } from "@earendil-works/pi-roam/v1/web/home";
import { useLayoutEffect } from "react";
import { TasksApp } from "./contract.ts";
import { messages } from "./messages.ts";

/** Three staggered Kanban columns on the brand's 5×5 pixel grid. */
const BOARD: PixelGlyph = {
	columns: 5,
	cells: [
		[0, 0, "coral"],
		[1, 0, "coral"],
		[2, 0, "coral"],
		[3, 0, "coral"],
		[0, 2, "yellow"],
		[1, 2, "yellow"],
		[2, 2, "yellow"],
		[0, 4, "cyan"],
		[1, 4, "cyan"],
	],
};

/** Tells Home the tile before the page paints; it draws nothing itself. */
export function TasksTile({ onTile }: HomeTileProps) {
	const { t } = useMessages(messages);
	const title = t("app");
	useLayoutEffect(() => {
		onTile({ title, glyph: BOARD, path: homePath([], TasksApp) });
	}, [onTile, title]);
	return null;
}
