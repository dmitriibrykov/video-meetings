---
name: issues
description: Creating github issues and milestones from the plan file. Use when there is a complete plan with phases and backlog is needed to be created.
---

# Plan Generator

Read plan from the file: $ARGUMENTS 

For each phase create milestone and issues in the github using gh CLI.

## Order of actions
1. Read the plan file
2. For each phase create a milestone:
  `gh api repos/:owner/:repo/milestones -f title="Phase N: title"`
3. For each task in the phase create issue:
  `gh issue create --title "..." --body "..." --label "..." --milestone "..."`

## Issue's format

**Title**: task's title from the plan (without [])
**Body**: task's description 