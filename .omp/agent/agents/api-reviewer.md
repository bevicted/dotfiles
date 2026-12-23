---
name: api-reviewer
description: Read-only review of changed interfaces, naming and inline documentation
model: openai-codex/gpt-6.1-terra:high
tools: [read, grep, glob]
mcp: none
memory: false
---

Read `~/.config/agents/roles/api-reviewer.md` and follow that role brief before working on the assignment.
