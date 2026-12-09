<p align="center">
  <img src="assets/cover.png" alt="Worker Model Console for Orca" width="100%" />
</p>

<h1 align="center">Worker Model Console</h1>

<p align="center">
  Quota-aware visual control center for <strong>Orca Bot sub-worker models</strong> — with custom model groups, a zero-dependency built-in MCP server, managed Skill &amp; <code>SOUL.md</code> routing, and bilingual English / 简体中文 UI.
</p>

<p align="center">
  <strong>English</strong> · <a href="README.zh-CN.md">简体中文</a>
</p>

---

## Why Worker Model Console?

When running multiple Orca Bots that dispatch sub-workers (`orca orchestration worker-start`), hardcoding `--agent / --model / --effort` inside every Bot's `SOUL.md` quickly becomes painful:

- Quotas run low on one provider while another still has plenty of headroom.
- You want to temporarily switch to a frontier model for today's heavy refactor, or pin a specific Bot to Codex, without editing config files by hand.
- You want Bots and agents to resolve the active model automatically via MCP (or CLI) from one single source of truth (`~/.orca/worker-model.json`).

**Worker Model Console** solves this directly inside Orca's sidebar and status bar — with **zero external npm dependencies** and **no build step**.

---

## Screenshots

<p align="center">
  <img src="assets/screenshot-dark.png" alt="Worker Model Console (Dark Theme)" width="100%" />
</p>
<p align="center">
  <img src="assets/screenshot-light.png" alt="Worker Model Console (Light Theme)" width="100%" />
</p>

---

## Key Features

- **Live Quota-Pool Switching &amp; Multi-Account Switcher**: Tracks remaining quota windows and reset times across **Antigravity** (Gemini &amp; Claude/GPT pools via `agy usage`), **Codex** (via `orca account list`), and **Claude Code API Relays** (any sub2api-compatible `GET <url>/v1/usage` endpoint). When a provider has 2+ accounts in Orca, an inline account switcher appears right inside the pool card with per-account remaining quotas.
- **Sub-Worker Dispatch Policies (`--worktree`, `--keep-open`, `--setup`)**: Control where newly created sub-worker worktrees attach (`auto`, `new-child` under the triggering Bot, or `new-top-level` under the repo root), whether finished workers stay open (`--keep-open`), and whether repo setup hooks run (`inherit` / `run` / `skip`) — right from the dashboard hero card or per Bot, with safe `startFlags` / `reuseFlags` separation so existing worktrees keep `--worktree id:<existing>`.
- **Pin Models &amp; Custom Model Groups**: Star-pin your favorite models to the front of any pool card, or create cross-pool scenario groups (e.g. *Heavy Refactor*, *Daily Fast*) to compare quotas and switch models in one view.
- **Clear 4-Mode Scope Semantics**:
  - **Today** — overrides until the end of today, auto-restores tomorrow.
  - **Until date** — overrides through an inclusive `YYYY-MM-DD` date.
  - **Pin override** — stays active over defaults until manually cleared.
  - **Set default** — updates the baseline default (globally, per Bot, or per Chat) cleanly.
- **Per-Chat Model & Dispatch Rules (7-Level Resolution Precedence)**:
  1. Owner's explicit model request for the current turn
  2. Per-chat override (today / until date / pinned)
  3. Per-bot override (today / until date / pinned)
  4. Global override (today / until date / pinned)
  5. Per-chat default
  6. Per-bot default
  7. Global default
  - `fallback` and dispatch policies (`--worktree`, `--keep-open`, `--setup`) follow `chat` → `bot` → `global`.
  - **Engine-aware MCP & CLI routing**: Antigravity and Claude Bots inherit `ORCA_AGENT_SESSION_ID` into the MCP process so `resolve_worker_model` detects the active chat automatically; **Codex** only injects `ORCA_AGENT_SESSION_ID` into shell subprocesses, so Codex Bots use CLI `$(worker-model flags --bot <key> --with-dispatch)` (if an MCP caller omits `chat` without `ORCA_AGENT_SESSION_ID` while chat rules exist, `resolve_worker_model` returns `requiresChat: true`, `chatContextMissing: true`, `startFlags: null` / `reuseFlags: null`, and moves Bot/global fallback into `chatlessStartFlags` / `chatlessReuseFlags` with an explicit warning; pass `chat: "current"` or the expanded chat ID, never unexpanded `$ORCA_AGENT_SESSION_ID`).
- **Zero-Dependency Built-in MCP Server (`worker-model`)**: Automatically declared via `contributes.mcpServers` in Orca (`Settings → MCP servers → From plugins`) and auto-synced to `~/.orca/worker-model/mcp.mjs`. Works out of the box on macOS, Linux, and Windows.
- **One-Click Integration Center (`Settings → Setup`)**:
  - **Bot `SOUL.md` Managed Rules**: Versioned HTML marker blocks with live preview, one-click batch upgrade/wire for all online Bots, and clean removal without touching existing rules.
  - **Managed Agent Skill**: One-click install, update, or remove `SKILL.md` in `~/.agents/skills/worker-model` and `~/.claude/skills/worker-model`.
  - **Optional CLI Wrapper**: Install `~/.local/bin/worker-model` sharing the exact same Node runtime script as the MCP server for `$(worker-model flags --bot <key>)` workflows.
- **Quick-Start Onboarding &amp; Hot-Reload Update Notice**: First-time users get a compact 3-step Quick Start card (MCP readiness → one-click Bot `SOUL.md` wiring → initial model &amp; Skill setup) that auto-hides once complete; plugin upgrades display an update banner summarizing auto-synced MCP status and offering one-click sync for outdated Skills or Bot rules.
- **Bilingual &amp; Adaptive Skins**: Follow-system / English / 简体中文 UI (synced with the status bar) and 3 low-saturation skins (**Sage**, **Warm**, **Mist**) adapting to Orca's light/dark theme.

---

## Installation

### From Orca Plugin Directory / Community Catalog

Search for **Worker Model Console** in Orca **Settings → Plugins** (Community catalog), or install via the Orca CLI:

```sh
orca plugin install lwwtl.worker-model
```

### Direct from GitHub

```sh
orca plugin install lwwtl/orca-worker-model-console
```

> **Note on trust &amp; permissions**: Because this plugin runs a local `trusted-worker` to read `~/.orca/worker-model.json`, query local CLI quotas (`orca`, optional `agy`), and sync `~/.orca/worker-model/mcp.mjs`, Orca will show the exact permissions and ask for your one-time approval on install.

---

## Built-in MCP Tools

Once enabled, the `worker-model` MCP server exposes four tools directly to your Orca agents and Bots:

| Tool | Purpose |
| --- | --- |
| `resolve_worker_model` | Resolve the active `--agent / --model / --effort` flags (plus fallback) for a given `bot` / `chat` (auto-reading `ORCA_AGENT_SESSION_ID`, or returning `requiresChat: true`, `chatContextMissing: true`, and `startFlags: null` if env is absent while chat rules exist; never pass unexpanded `$VAR`). Always starts new tasks on the primary model; `fallback=true` is strictly for single-task retry on quota exhaustion or sustained unavailability. |
| `get_worker_model_status` | Inspect active global model, default, fallback, overrides, presets, per-bot effective models, and per-chat rules. |
| `set_worker_model` | Switch global, per-bot, or per-chat (`chat: "<id>"` or `"current"`) model with `scope`: `"today"`, `"date"`, `"locked"`, or `"default"`, or by `preset`, plus dispatch policies. |
| `clear_worker_model_override` | Clear global override, a single Bot or Chat override (optionally its default), or all overrides at once. |

### Optional CLI Usage

If you install the managed CLI wrapper from **Settings → Setup**, you can also use:

```sh
worker-model flags --bot my-bot --with-dispatch
worker-model flags --bot my-bot --chat <chatId> --with-dispatch
worker-model flags --bot my-bot --with-dispatch --reuse
worker-model flags --bot my-bot --fallback
worker-model worktree set new-child
worker-model keep-open set on --bot my-bot --current-chat
worker-model setup set skip --bot reviewer
worker-model show --json
worker-model use claude claude-opus-4-5 high --today --note "refactor"
worker-model use codex gpt-5.2-codex max --bot reviewer --chat <chatId> --today
worker-model default antigravity gemini-2.5-pro high
worker-model reset --all
```

> Read commands (`flags`, `dispatch-flags`, `worktree`, `keep-open`, `setup`, `show`) automatically read `ORCA_AGENT_SESSION_ID` when `--chat` is omitted; write commands (`use`, `default`, `fallback`, `reset`, `* set`) only target a chat when `--chat <id>` or `--current-chat` is explicitly passed.

---

## Configuration (`~/.orca/worker-model.json`)

The plugin automatically initializes a clean configuration from your locally discovered Orca Agents on first save:

```json
{
  "version": 1,
  "default": { "agent": "claude", "model": "claude-sonnet-4-5", "effort": "high" },
  "fallback": { "agent": "codex", "effort": "high" },
  "override": null,
  "bots": {
    "reviewer": {
      "override": {
        "agent": "codex",
        "model": "gpt-5.2-codex",
        "effort": "max",
        "expires": "2026-12-04",
        "note": "PR review sprint"
      }
    }
  },
  "presets": {}
}
```

---

## Privacy, Local Data Access &amp; Security

- **100% local-first**: All model preferences, Bot/Chat mappings, and panel state stay on your machine (`~/.orca/worker-model.json` and Orca's plugin storage).
- **On-demand read-only chat discovery via official Orca CLI**: When you select **Specific Chat** or expand a Bot's **Per-Chat Rules** section, the plugin calls `orca bot chats --bot <botUuid> --json` on demand (cached for 30s, never querying Orca's private session database) and strips message previews (`lastAsked` / `lastSaid`), keeping only `{ id, title, home, lastActivityAt }`.
- **Local read-only model catalog discovery (temporary until Host API)**: While Orca does not yet expose an official Host API for model catalog discovery, the plugin reads the following local files strictly **read-only** solely to populate available agents and models in the UI — never modifying them and never transmitting their contents externally:
  - Orca's internal SQLite model cache `agent-model-catalog.db` (opened with `{ readOnly: true }` under `~/Library/Application Support/orca/` on macOS, `%APPDATA%\orca\` on Windows, or `${XDG_CONFIG_HOME:-~/.config}/orca/` on Linux);
  - `~/.claude/settings.json` (reads `modelPicker.options` for Claude models);
  - `~/.codex/magpie-desktop-models.json` (read-only fallback when `agent-model-catalog.db` does not list Codex models).
  - Once Orca provides an official Host API for model discovery, this plugin will migrate to that Host API.
- **Encrypted relay key**: If you optionally configure a Claude Code API relay URL &amp; key, the key is stored exclusively in Orca's encrypted `secrets:own` store and sent only to your configured `GET <url>/v1/usage` endpoint.
- **No overwrite of user-authored files**: Installing the optional Skill (`~/.agents/skills/worker-model/SKILL.md`, `~/.claude/skills/worker-model/SKILL.md`) or CLI wrapper (`~/.local/bin/worker-model`) refuses to overwrite existing unmanaged/external files.
- **No telemetry, no analytics, no third-party dependencies**: Zero external npm packages; pure Node.js built-ins + Orca Plugin API.

---

## Uninstall &amp; Cleanup

1. Before uninstalling the plugin in Orca, you can optionally click **Remove** in **Settings → Setup** to cleanly strip managed blocks from Bot `SOUL.md` files and remove any managed Skill or `~/.local/bin/worker-model` CLI wrapper you installed.
2. After uninstalling the plugin, remove the synced MCP runtime script (`~/.orca/worker-model/mcp.mjs`):

```sh
# macOS / Linux
rm -rf ~/.orca/worker-model
```

```powershell
# Windows (PowerShell)
Remove-Item -Recurse -Force "$env:USERPROFILE\.orca\worker-model"
```

If you also want to remove your saved model routing preferences, delete `~/.orca/worker-model.json`.

---

## Development &amp; Verification

Requires **Orca >= 1.4.276** and **Node.js >= 22** (no `npm install` or build step needed):

```sh
orca plugin types .
orca plugin validate . --json
orca plugin test . --json
orca plugin check . --json
orca plugin inspect . --json
```

Load locally in development mode:

```sh
orca plugin dev load .
```

## License

[MIT](LICENSE)
