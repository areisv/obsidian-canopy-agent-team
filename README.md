# Canopy Agent Team

**Watch your AI agent team work in real time, right inside Obsidian.**

Canopy Agent Team turns your Claude Code and Codex sessions into a small, calm office. The main agent sits at the big desk, its subagents and Codex helpers sit below with a line back to the lead, and a balloon next to each one says what it is doing right now: reading a file, running a command, delegating a task, waiting for you.

It only **reads** the transcript files your agents already write. No hooks, no config changes, no network. The one thing it can write is your own custom agent files, and only when you press Save or Delete in the Manage custom agents window.

<p align="center"><img src="docs/screenshot.png" alt="Canopy Agent Team: lead agents with their subagents, status balloons, Idle row and activity feed" width="380"></p>

> Unofficial community plugin. Not affiliated with or endorsed by Anthropic or OpenAI. "Claude" and "Claude Code" are trademarks of Anthropic, "Codex" is a trademark of OpenAI.

## Features

- **Live team view**: lead agent on top, subagents and Codex runs below, each with a status balloon that updates every second.
- **Background subagents done right**: helpers started with `run_in_background` stay "working" until they really finish, and come back to their desk if they resume.
- **Codex as a helper**: `codex exec` runs started by Claude sit as that Claude's helper. Standalone Codex sessions show up as their own lead.
- **Colour by model**: Opus, Sonnet, Haiku and Codex each get their own calm accent colour.
- **Custom agent names**: subagents you define in `.claude/agents/*.md` show a ★ nickname and a coloured role badge (for example `★ Pandora [Tester]`), plugin agents show a grey badge with the plugin name. See [Custom agent names](#custom-agent-names).
- **Manage custom agents**: add, edit, duplicate and delete the subagents in `.claude/agents` (this vault) and `~/.claude/agents` (all projects) from a form with a live card preview, no YAML typing needed. See [Managing custom agents](#managing-custom-agents).
- **Workflow cards**: with the [Canopy AI Workflow Editor](https://github.com/areisv/obsidian-canopy-ai-workflow-editor) plugin installed, each workflow an agent is following shows as a card under that agent, so you can see which agent is using which workflow right now. Click a card to open the flow in the editor.
- **Idle group**: finished agents move to a compact, faded "Idle" grid at the bottom with their last task, so you can see what just happened.
- **Activity feed**: an optional list of recent events under the room.
- **10 layouts**: floating popup, left / right sidebar, main-area tab, and top / bottom splits on every side (for example above your chat panel).
- **Fold the pane** in split layouts down to a single header bar, click to unfold.
- **Reveal on new task**: switches to the Canopy tab when an agent starts working, without stealing keyboard focus.
- **1-minute demo**: run `Canopy Agent Team: Play 1-minute demo` from the command palette to see it in action without any agent running.

## Requirements

- Obsidian desktop (Windows, macOS or Linux). Mobile is not supported because the plugin reads files from your home folder.
- At least one of:
  - [Claude Code](https://docs.claude.com/en/docs/claude-code) (CLI, IDE extension or an Obsidian chat plugin built on it)
  - [Codex CLI](https://github.com/openai/codex)

Developed and tested on Windows 11. macOS and Linux use the same paths and should work, reports are welcome.

## Installation

### Community plugins (after approval)

Settings → Community plugins → Browse → search **Canopy Agent Team** → Install → Enable.

### BRAT (beta)

1. Install [BRAT](https://github.com/TfTHacker/obsidian42-brat).
2. BRAT → Add beta plugin → `areisv/obsidian-canopy-agent-team`.
3. Enable **Canopy Agent Team** in Settings → Community plugins.

### Manual

1. Download `main.js`, `manifest.json` and `styles.css` from the [latest release](https://github.com/areisv/obsidian-canopy-agent-team/releases/latest).
2. Put them in `<your vault>/.obsidian/plugins/canopy-agent-team/`.
3. Reload Obsidian and enable the plugin.

## Usage

- Click the **users** icon in the ribbon, or run `Canopy Agent Team: Toggle (saved position)` from the command palette.
- Change the layout from the button in the room header, from Settings, or with the `Open as …` commands.
- Start any Claude Code or Codex session. The team appears within a few seconds.

## Settings

| Setting | What it does |
|---|---|
| Position | Where the room opens (10 layouts) |
| Split pane size | Size (%) of the room in top / bottom layouts |
| Full-height popup | Popup opens at full window height |
| Open on startup | Open the room when Obsidian starts |
| Show Codex | Also read Codex sessions |
| Reveal on new task | Switch to the room tab when a new task starts |
| Idle sessions kept at the top | How many finished sessions stay in the main group |
| Idle agents to show | How many finished agents stay in the faded Idle row (0 = hide) |
| Show workflows | Workflow cards under each agent (needs Canopy AI Workflow Editor) |
| Show activity feed | Recent events list under the room |
| Hide commands in balloons | Shell commands show only "Running a command" (handy for screenshots) |
| Session idle timeout (minutes) | When a quiet session counts as finished |
| Custom agents | Opens the Manage custom agents window |
| Reset popup position | Move the popup back to the default place |

## Custom agent names

Give your own subagents a nickname and a role badge by adding two optional fields to their frontmatter. Claude Code ignores fields it does not know, so the agent keeps working as before.

```yaml
---
name: tester            # the id Claude uses (subagent_type)
description: Use after changing code to run the tests...
model: sonnet
color: green            # standard Claude Code field, also colours the badge
canopy-name: Pandora      # nickname shown on the card
canopy-role: Tester     # role badge
---
```

The card then shows `★ Pandora [Tester]` with the task title on the grey line, and the activity feed says "Delegating to Pandora (Tester)". Files are read from `<vault>/.claude/agents/` and `~/.claude/agents/` every 15 seconds, the vault copy wins when both define the same name. Without the `canopy-*` fields a custom agent still gets the ★ and its id as the name. Supported `color` values: red, blue, green, yellow, purple, orange, pink, cyan or a hex code.

## Managing custom agents

Open the window from the person-with-gear button in the Canopy header, the command palette (`Canopy Agent Team: Manage custom agents`) or **Settings → Custom agents → Manage**.

- **List**: every agent in both folders with its ★ nickname, role badge, id, model and description. Filter by name, nickname or role. An agent in `~/.claude/agents` that has the same name as one in the vault is marked **overridden**, because Claude Code uses the vault copy there. Files without a `name` field are listed as **no name** so you can fix them.
- **New / Edit / Duplicate**: fill in Location, Name (the id Claude calls, also the file name), Nickname, Role badge, Color, Model, Tools, Description and System prompt. The card preview at the top updates as you type. Save with the button or Ctrl/Cmd + Enter.
- **Delete**: asks first, then moves the file to your system trash so you can restore it.

Editing keeps everything else in the file as it was: fields the form does not know (for example `permissionMode`), comments, YAML lists and line endings are left untouched, and a field is only rewritten when you change it. Saving without changes does not touch the file. Claude Code reads agent files when a session starts, so start a new session (or reload agents) to use your changes.

## Privacy and file access

Obsidian asks plugins to disclose anything they do outside the vault. Here is everything this plugin touches:

**Reads (read-only, outside your vault)**

| Path | Why |
|---|---|
| `~/.claude/projects/**/*.jsonl` | Claude Code session transcripts: what each agent is doing |
| `~/.claude/projects/**/subagents/agent-*.jsonl` and `.meta.json` | Subagent transcripts and names |
| `~/.claude/sessions/*.json` | Session titles |
| `~/.claude/agents/*.md` | Frontmatter of your custom subagents (name, color, nickname) |
| `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl` | Codex transcripts (only when "Show Codex" is on) |

If `CLAUDE_CONFIG_DIR` is set, it is used instead of `~/.claude`.

**Reads (inside your vault)**: `.claudian/sessions/*.meta.json`, only the title, to label agents with the chat tab name when you use the Claudian chat plugin. Nothing happens if the folder does not exist. It also reads the frontmatter of `.claude/agents/*.md` in the vault (project-level custom subagents) for nicknames and role badges. When the Canopy AI Workflow Editor plugin is enabled, it reads that plugin's in-memory workflow list (asking it to scan once if it has not yet, no file access of its own) to match the rule files an agent reads against the workflows they contain.

**Writes**: the plugin's own `data.json` (your settings and the short list of recently finished agents shown in the Idle row). When you press Save or Delete in the Manage custom agents window, and only then, it also creates, changes, renames or moves to the trash the `.md` file of that agent in `<vault>/.claude/agents/` or `~/.claude/agents/`. Agent names are checked (lowercase letters, numbers and hyphens), so it cannot write anywhere else.

**Never**: no network requests, no telemetry, no changes to Claude Code or Codex settings, no hooks, no writes to transcripts or session files.

Transcripts can contain sensitive text. Balloons show short summaries such as file names, search terms and commands. **Hide commands in balloons** hides shell commands, but file names and task titles are still visible, so think twice before sharing your screen.

## How it works

Claude Code and Codex append every step of a session to a JSONL transcript. Canopy Agent Team scans those folders every few seconds, reads only the new lines of files that changed, and turns each tool call into a short balloon (`Reading Hero.tsx`, `Running npm test`, `Delegating to Explore: …`). Subagent transcripts are linked to the lead that started them.

## Contributing

Issues and pull requests are welcome. The plugin is plain JavaScript in a single `main.js` with no build step: edit, copy the three files into a test vault, and reload the plugin.

## License

[MIT](LICENSE) © 2026 Seksit W.
