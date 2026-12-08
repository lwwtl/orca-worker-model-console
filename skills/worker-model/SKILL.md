---
name: worker-model
description: Resolve and switch Orca Bot sub-worker models via the Worker Model Console MCP server or CLI. Use whenever spawning a sub-worker (e.g. `orca orchestration worker-start`) or when the owner asks to switch, check, or reset default/temporary worker models.
---

<!-- orca-worker-model-skill:v4:bilingual -->

# Worker Model Routing (Orca Bot Sub-Workers)

Use this skill to keep sub-worker model selection synchronized with `~/.orca/worker-model.json` and the **Worker Model Console** Orca plugin.

## Core Rules

1. **Never hardcode `--agent / --model / --effort`** when starting a sub-worker unless the owner explicitly named a model for the current turn.
2. **Resolve before dispatch**:
   - **Preferred (MCP)**: Call the `worker-model` MCP tool `resolve_worker_model` (pass `bot` with your bot directory key or display name when known). Use `startFlags` (which includes `--agent / --model / --effort` plus any configured `--worktree`, `--keep-open`, and `--setup`) when creating a **new** worktree, or `reuseFlags` alongside `--worktree id:<existing>` when reusing an existing workspace.
   - **CLI fallback**: If the MCP tool is not enabled for the current session, splice `$(worker-model flags --bot <botKey> --with-dispatch)` for new worktrees, or `$(worker-model flags --bot <botKey> --with-dispatch --reuse)` when reusing an existing workspace.
3. **Fallback red lines (never pre-empt or carry over across tasks)**:
   - **Start every new task on the primary model**: Every newly dispatched task must start on the active primary model (without `fallback`). Never pre-emptively pass or carry over `fallback: true` / `--fallback` across tasks because of a past transient error (e.g. upstream 503).
   - **Single-retry for the current failed task only**: Only after the **current** task actually fails due to primary-engine quota exhaustion or sustained unavailability may you retry **that failed task once** with `resolve_worker_model(bot, fallback: true)` or `$(worker-model flags --bot <botKey> --with-dispatch --fallback)` (add `--reuse` when reusing an existing worktree), without affecting any subsequent new tasks.
4. **Precedence** (highest to lowest):
   1. Owner's explicit model request for the current turn
   2. Per-bot override (today / until date / pinned)
   3. Global override (today / until date / pinned)
   4. Per-bot default
   5. Global default

## Handling Owner Model-Switch Requests in Chat

When the owner says something like "switch workers to Opus today", "pin Codex for bot-2", "change default to Gemini 4 Neon", or "restore defaults":

- Prefer the `worker-model` MCP tools (`set_worker_model`, `clear_worker_model_override`, `get_worker_model_status`) so the Orca panel and status bar update immediately.
- Scope mapping:
  - "today only" / "仅今日" → `scope: "today"`
  - "until YYYY-MM-DD" / "临切至某日" → `scope: "date"`, `expires: "YYYY-MM-DD"`
  - "override until cleared" / "持续覆盖" → `scope: "locked"`
  - "set as default" / "设为默认" → `scope: "default"`
  - Worktree placement / 新建工作区挂载位置 → `worktree: "new-child"` (under Bot) / `"new-top-level"` (under repo root) / `"auto"` (bot decides) / `"inherit"` (clear per-bot override)
  - Keep-open & setup hooks / 完工保留与 Setup Hook → `keepOpen: true | false | "inherit"`, `setup: "inherit" | "run" | "skip" | "follow"`
