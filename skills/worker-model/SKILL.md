---
name: worker-model
description: Resolve and switch Orca Bot sub-worker models via the Worker Model Console MCP server or CLI. Use whenever spawning a sub-worker (e.g. `orca orchestration worker-start`) or when the owner asks to switch, check, or reset default/temporary worker models.
---

<!-- orca-worker-model-skill:v5:bilingual -->

# Worker Model Routing (Orca Bot Sub-Workers)

Use this skill to keep sub-worker model selection synchronized with `~/.orca/worker-model.json` and the **Worker Model Console** Orca plugin, with full support for **per-chat** model & dispatch overrides.

## Core Rules

1. **Never hardcode `--agent / --model / --effort`** when starting a sub-worker unless the owner explicitly named a model for the current turn.
2. **Resolve before dispatch (chat-aware)**:
   - **Antigravity / Claude Bots (MCP preferred)**: Call the `worker-model` MCP tool `resolve_worker_model` (pass `bot` with your bot directory key or display name when known). Antigravity and Claude inherit `ORCA_AGENT_SESSION_ID` into the MCP process, so the current chat is detected automatically. Use `startFlags` (which includes `--agent / --model / --effort` plus any configured `--worktree`, `--keep-open`, and `--setup`) when creating a **new** worktree, or `reuseFlags` alongside `--worktree id:<existing>` when reusing an existing workspace.
   - **Codex engine or `chatContextMissing: true` warning (CLI preferred)**: Codex injects `ORCA_AGENT_SESSION_ID` into shell subprocesses rather than MCP servers. Whenever `resolve_worker_model` returns `chatContextMissing: true` (`requiresChat: true`), `startFlags`, `reuseFlags`, and `flags` are intentionally `null` (`chatlessStartFlags` / `chatlessReuseFlags` are provided only as explicit chatless context). For Codex Bots — or on any `chatContextMissing` warning — use CLI `$(worker-model flags --bot <botKey> --with-dispatch)` for new worktrees (`--reuse` when reusing an existing workspace), or pass the expanded actual chat ID to `resolve_worker_model` (never pass an unexpanded `"$ORCA_AGENT_SESSION_ID"` literal in MCP JSON arguments).
3. **Fallback red lines (never pre-empt or carry over across tasks)**:
   - **Start every new task on the primary model**: Every newly dispatched task must start on the active primary model (without `fallback`). Never pre-emptively pass or carry over `fallback: true` / `--fallback` across tasks because of a past transient error (e.g. upstream 503).
   - **Single-retry for the current failed task only**: Only after the **current** task actually fails due to primary-engine quota exhaustion or sustained unavailability may you retry **that failed task once** with `resolve_worker_model(bot, fallback: true)` or `$(worker-model flags --bot <botKey> --with-dispatch --fallback)` (add `--reuse` when reusing an existing worktree), without affecting any subsequent new tasks.
4. **Precedence** (7 levels, highest to lowest):
   1. Owner's explicit model request for the current turn
   2. Per-chat override (today / until date / pinned)
   3. Per-bot override (today / until date / pinned)
   4. Global override (today / until date / pinned)
   5. Per-chat default
   6. Per-bot default
   7. Global default
   - `fallback` and dispatch policies (`--worktree`, `--keep-open`, `--setup`) follow `chat` → `bot` → `global`.

## Handling Owner Model-Switch Requests in Chat

When the owner says something like "switch workers to Opus today", "pin Codex for bot-2", "use Sonnet in this chat", or "restore defaults":

- Prefer the `worker-model` MCP tools (`set_worker_model`, `clear_worker_model_override`, `get_worker_model_status`) so the Orca panel and status bar update immediately.
- Scope mapping:
  - "today only" / "仅今日" → `scope: "today"`
  - "until YYYY-MM-DD" / "临切至某日" → `scope: "date"`, `expires: "YYYY-MM-DD"`
  - "override until cleared" / "持续覆盖" → `scope: "locked"`
  - "set as default" / "设为默认" → `scope: "default"`
  - Per-chat targeting / 仅针对当前或指定聊天 → pass `bot` plus `chat: "current"` (requires `ORCA_AGENT_SESSION_ID` in MCP env) or `chat: "<chatId>"`; in Codex/no-env shells, use CLI `worker-model use ... --bot <botKey> --current-chat` or `--chat <chatId>`.
  - Worktree placement / 新建工作区挂载位置 → `worktree: "new-child"` (under Bot) / `"new-top-level"` (under repo root) / `"auto"` (bot decides) / `"inherit"` (clear current-level override)
  - Keep-open & setup hooks / 完工保留与 Setup Hook → `keepOpen: true | false | "inherit"`, `setup: "inherit" | "run" | "skip" | "follow"`
