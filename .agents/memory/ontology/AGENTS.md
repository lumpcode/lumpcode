# Ontology

What each entity is, why it exists, and how it relates to the others. Link to types and schemas. Do not paste them.

| File | Holds |
| --- | --- |
| `project.md` | A git repo with `.lumpcode/`; `project.json` versus `local.json` |
| `lump.md` | One campaign folder: `contexts` plus `workflow` (and optional `followup`), removed fields, config precedence, `disabled` |
| `context.md` | One unit of work; names, variables, dependencies |
| `context-status.md` | `toDo` / `branchPushed` / `finished` and the marker commit that decides it |
| `command.md` | The agent a workflow's `agent.prompt()` runs: `agent.command`, a tag or an imported module |
| `workspaces.md` | Project, execution, and branch workspaces; discovery worktrees |
| `branches.md` | Primary, discovery, base, and work branches; lines |
| `worker.md` | Worker, supervisor, orchestrator loops, executor, group, due item, LumpExecution, line, worktrees, transcript, dashboard |
| `recipe.md` | Recipe factories versus the kit |
| `backlog-item.md` | `desc.yml` items, tickets, and the files beside them (`requirements.md`, `expect.yml`, `learnings.md`) |
