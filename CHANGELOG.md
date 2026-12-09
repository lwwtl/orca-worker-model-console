# Changelog

All notable changes to **Worker Model Console** are documented in this file.

## [1.3.0] - 2026-12-09

### Added
- **Per-Chat Model & Dispatch Policy Scope (`bots[botKey].chats[chatId]`)**: Configure model overrides (`today` / `date` / `pinned`), chat defaults, chat fallbacks, and chat-level dispatch policies (`--worktree`, `--keep-open`, `--setup`) independently for any Bot chat.
- **7-Level Symmetric Resolution Precedence**: `explicit turn` → `chat override` → `bot override` → `global override` → `chat default` → `bot default` → `global default`, with 3-tier `chat` → `bot` → `global` inheritance for `fallback` and dispatch policies.
- **On-Demand Chat Discovery (`bot.chats` RPC via `orca bot chats --bot <botUuid> --json`)**: Lazily fetches active chats with a 30s TTL cache, strips large `lastAsked`/`lastSaid` payloads immediately, silently syncs changed titles, preserves closed/historical chat rules with a clear badge, and keeps dashboard first-load zero-overhead.
- **MCP & CLI Chat Awareness + Anti-Silent-Fallback Guardrail**:
  - `resolve_worker_model` and `get_worker_model_status` accept `chat` and automatically read `ORCA_AGENT_SESSION_ID` when omitted (Antigravity & Claude MCP processes inherit it automatically).
  - When `chat` is omitted, `ORCA_AGENT_SESSION_ID` is absent (e.g. Codex or shared MCP servers), and the target Bot has effective chat rules, `resolve_worker_model` refuses to fall back silently: it sets `requiresChat: true` and `chatContextMissing: true`, clears `flags` / `startFlags` / `reuseFlags` to `null` (exposing Bot/global fallback under `chatlessStartFlags` / `chatlessReuseFlags` only as non-chat context), and emits an actionable bilingual warning recommending CLI `$(worker-model flags --bot <key> --with-dispatch)` or explicit `chat: "current"` / expanded chat ID.
  - `set_worker_model`, `clear_worker_model_override`, and CLI subcommands (`flags`, `dispatch-flags`, `worktree`, `keep-open`, `setup`, `show`, `use`, `default`, `fallback`, `reset`) support `--chat <id>` / `--current-chat` (`chat: "current"`). Explicit `chat` without a resolvable Bot or empty/unexpanded `$VAR` chat IDs fail fast instead of falling back silently.
- **Managed Rules v5 (`MANAGED_VERSION = 5`)**: Updated `SOUL.md` blocks (automatically preferring CLI for Codex Bots and MCP for Antigravity/Claude Bots) and `SKILL.md` with 7-level precedence and `chatContextMissing` handling.
- **Bilingual UI Enhancements**: 3-mode target switcher (`All Bots` / `Specific Bot` / `Specific Chat`) with searchable 25-item-capped chat selector in the picker, per-chat management inside expanded Bot cards, and chat rule counters in the hero card and status bar.

## [1.2.4] - 2026-12-08

### Changed
- **Managed routing rules v4 (strict fallback guardrails)**: Upgraded `MANAGED_VERSION` to `4` across Bot `SOUL.md` blocks and managed `SKILL.md` (`skills/worker-model/SKILL.md`), enforcing that every newly dispatched task must start on the primary model (never pre-emptively carrying over `fallback: true` / `--fallback` across tasks after transient errors such as `503`), and restricting fallback strictly to a single-retry for the current failed task on quota exhaustion or sustained unavailability while preserving `startFlags` / `reuseFlags` / `--with-dispatch`.
- **Hardened `resolve_worker_model` MCP tool**: Tightened the `resolve_worker_model` tool description, `fallback` parameter schema description, CLI `--help` note, and returned `usingFallback` / `fallbackPolicy` guidance (also aligned UI hint in `src/i18n.ts` and `README*.md`).

### Fixed
- **Startup locale configuration race**: `locale.configure` now awaits `initStoragePromise` before applying `localePref`, preventing startup `loadLocale()` from overwriting an early locale switch.

## [1.2.3] - 2026-12-08

### Fixed
- **Protect unmanaged Skill & CLI files**: `installSkill()` and `installManagedCli()` now inspect target state before writing and refuse to overwrite existing user-authored (`unmanaged` / `external`) files at `~/.agents/skills/worker-model/SKILL.md`, `~/.claude/skills/worker-model/SKILL.md`, or `~/.local/bin/worker-model` (consistent with uninstall guards, and without exposing overwrite buttons in the UI).
- **Bot key path-traversal hardening**: Validated `botKey` across `inspectBotSoulFile()`, `buildBotSoulBlock()`, `wireBotSoulFile()`, `unwireBotSoulFile()`, and `resolveBotId()` in `src/mcp.mjs` against empty values, `.` / `..`, path separators, drive prefixes, and control characters before resolving `~/.orca/bots/<botKey>/SOUL.md`.

### Documentation
- **Local read-only model discovery disclosure**: Disclosed local read-only reads of Orca's internal `agent-model-catalog.db`, `~/.claude/settings.json`, and `~/.codex/magpie-desktop-models.json` in `README.md` and `README.zh-CN.md`, noting planned migration once an official Orca Host API is available.
- **Uninstall cleanup instructions**: Documented manual removal of `~/.orca/worker-model/mcp.mjs` (and `~/.orca/worker-model/`) after uninstalling the plugin in `README.md` and `README.zh-CN.md`.

## [1.2.2] - 2026-12-06

### Fixed
- **Windows Orca CLI resolution**: Prefer the host-bundled native CLI (`resources\bin\orca.exe` on Windows, `Contents/Resources/bin/orca` on macOS, `resources/bin/orca` on Linux) and run child CLI commands with `windowsHide: true` and a safe working directory outside the Electron app root, preventing Windows plugin workers from resolving bare `orca` to `.\Orca.exe` under `ELECTRON_RUN_AS_NODE=1` (which broke Codex quota polling, multi-account discovery, and live Bot/Agent discovery).
- **Windows `agy` lookup & stderr diagnostics**: Added `%LOCALAPPDATA%\agy\bin\agy.exe` detection on Windows and improved multi-line stderr summarization so Node.js stack traces surface the actual `Error:` message instead of the trailing `Node.js v24.x.x` footer.
- **Empty `seenModels` baseline**: Avoid marking initial models as `NEW` when a prior discovery stored an empty `seenModels` map.

## [1.2.1] - 2026-12-05

### Fixed
- Fixed Antigravity (Gemini / Claude & GPT) quotas not automatically refreshing after switching accounts when a background quota poll was already in flight, and immediately clears stale Antigravity quota bars into a loading state with generation guards so stale responses never overwrite the newly selected account.

## [1.2.0] - 2026-12-05

### Added
- **Sub-Worker Dispatch Policies (`--worktree`, `--keep-open`, `--setup`)**: Configure global and per-Bot defaults for new worktree placement (`auto` / `new-child` / `new-top-level`), keep-open after finish (`--keep-open`), and new-worktree setup hooks (`inherit` / `run` / `skip`) directly from the dashboard hero card footer, Bot editor, or **Settings → Models**.
- **Pool-Level Multi-Account Switcher**: Automatically detects providers with 2+ Orca accounts (Codex, Claude, Antigravity) via `orca account list`, displays each account's remaining quota inline in the pool card, and switches accounts in one click (`orca account select`) with automatic background quota settling.
- **MCP & CLI Dispatch Support (Managed Rules v3)**: `resolve_worker_model` now returns `startFlags` (for new worktrees) and `reuseFlags` (safe for reusing `--worktree id:<existing>` without clobbering worktree/setup flags); `set_worker_model` and CLI (`--with-dispatch`, `--reuse`, `worktree`, `keep-open`, `setup`) support full policy control.

### Fixed
- Fixed `input: Invalid input` error when applying model overrides without an explicit expiry date or note (strips `undefined` keys before strict Orca JSON-RPC validation).
- Fixed Codex quota showing an error immediately after switching accounts when Orca reports transient `status: "fetching"`.

## [1.1.0] - 2026-12-04

### Added
- **New-User Quick Start Guide**: Compact 3-step onboarding card on the dashboard that walks first-time users through built-in MCP readiness, one-click Bot `SOUL.md` wiring, and initial model/Skill setup — automatically hiding once all steps are complete (with dismiss & reopen support).
- **Hot-Reload & Version Update Banner**: Automatically detects plugin version upgrades against stored `plugin.lastSeenVersion`, reports auto-synced MCP runtime status, and offers one-click **`Sync all now`** (`integration.syncAll`) when installed Skills or Bot `SOUL.md` rules have newer managed versions.
- **Plugin Version Display**: Displays the active plugin version under **Settings → App → Environment & Catalog**.

## [1.0.0] - 2026-12-04

Initial open-source release for the Orca Community Plugin Catalog.

### Highlights
- **Quota-Pool Driven Dashboard**: Real-time quota monitoring and reset timers for Antigravity (Gemini & Claude/GPT pools), Codex, and sub2api-compatible Claude Code relays, with 3-tier active pool visual highlighting.
- **Pin Models & Custom Model Groups**: Pin favorite models inside any pool card and organize cross-pool workflow groups with live quota badges.
- **4-Mode Model Switching**: Distinct **Today**, **Until date**, **Pin override**, and **Set default** modes globally or per Bot, with 4-level resolution precedence and status bar sync.
- **Zero-Dependency Built-in MCP Server & CLI**: Auto-registered `worker-model` stdio MCP server (`resolve_worker_model`, `get_worker_model_status`, `set_worker_model`, `clear_worker_model_override`) and optional unified `~/.local/bin/worker-model` CLI wrapper.
- **Settings & Integration Center**: 4-tab Settings view (Models, Quotas, Setup, App) with one-click batch Bot `SOUL.md` managed rule upgrades, Skill sync, and relay configuration.
- **Bilingual UI & 3 Adaptive Skins**: Automatic / English / 简体中文 interface and Sage / Warm / Mist low-saturation skins adapting to Orca light and dark themes.
