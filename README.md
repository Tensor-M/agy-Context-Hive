# Context Hive

Right side-panel context monitor for Antigravity. Shows remaining headroom, token breakdown by block (system, tools, user, agent), subagents, swarm members, and model quotas.

<img src=".github/preview.png" width="360" alt="Context Hive">

## Install

macOS / Linux:

```bash
git clone https://github.com/Tensor-M/agy-Context-Hive ~/.gemini/config/plugins/context-hive
```

Windows (PowerShell):

```powershell
git clone https://github.com/Tensor-M/agy-Context-Hive "$HOME\.gemini\config\plugins\context-hive"
```

Antigravity CLI:

```bash
agy plugin install https://github.com/Tensor-M/agy-Context-Hive
```

Or download the zip from [Releases](https://github.com/Tensor-M/agy-Context-Hive/releases) and extract it into `~/.gemini/config/plugins/context-hive`.

## Open

Open **Context Hive** from the right side panel `+` menu, or ask your agent to open Context Hive.

## Update

```bash
git -C ~/.gemini/config/plugins/context-hive pull
```
