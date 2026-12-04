# Changelog

All notable changes to **Worker Model Console** are documented in this file.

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
