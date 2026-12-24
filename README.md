# Tasks

Simple task lists for Pi Roam to track TODOs and delegate tasks to agents.

## Features

- **Task lists (`monk3yd.tasks.list`)**: create a task list in any workspace or session and view it beside your conversation.
- **Minimal task tracking**: add tasks with optional notes, toggle `todo` / `in_progress` / `done`, filter by All / Open / Done, and remove tasks.
- **One-click agent delegation**:
  - When viewed inside a session, clicking **Delegate** sends the task to that session's main agent and marks it `in_progress`.
  - When viewed in a workspace, clicking **Delegate** creates a new session for the task, sends it to the agent, and links the session.
- **Agent tools** (`monk3yd__tasks__list`):
  - `make`, `read`, `add`, `update`, `remove` — agents can read tasks, add follow-ups, and mark delegated tasks `done`.
- **Mentions**: `@Task list` expands into a compact checklist in the agent's context.

## Development

```sh
npm install --ignore-scripts
npm run format
npm run check
npm test
npm run test:page
```
