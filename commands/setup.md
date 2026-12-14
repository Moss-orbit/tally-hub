---
description: Point Claude Code's status line at tally-hub (or remove it with --remove)
allowed-tools: Bash(node:*)
argument-hint: "[--remove]"
---

Run this command exactly, then show the user its output verbatim and nothing else:

```
node "${CLAUDE_PLUGIN_ROOT}/dist/tally-hub.js" setup claude $ARGUMENTS
```

If it exits non-zero, show its error and stop; do not edit any settings file yourself.
