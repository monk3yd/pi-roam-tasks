// Web-only side-part token and route shape for `monk3yd.tasks` (follows `pi-roam-plugins` convention).

import { checkValue } from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { plugin, type RouteShape } from "@earendil-works/pi-roam/v1/web";

const tasksWeb = plugin("monk3yd.tasks");

export const TasksPane = tasksWeb.sidePart<ConversationKey | undefined>("pane");

export const tasksPaneRoute: RouteShape<ConversationKey | undefined> = {
	parse: (segments) => {
		const [conversation, ...inner] = segments;
		if (conversation === undefined || conversation === "") return { value: undefined, inner: [] };
		if (checkValue(ConversationKey, conversation) !== undefined) return undefined;
		return { value: conversation as ConversationKey, inner };
	},
	format: (conversation) => (!conversation ? [] : [conversation]),
};
