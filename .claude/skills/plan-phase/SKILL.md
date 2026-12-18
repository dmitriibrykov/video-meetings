---
name: plan-phase
description: Break-up PRD into phases for implementation. Use, when there is a ready PRD and you need to create a development plan with independent phases.
---

# Plan Generator

Read PRD from the file: $ARGUMENTS

Create implementation plan and save in the file 'docs/plan-$ARGUMENTS.md' (use kebab-case). Be specific about the name and make it short.

## Plan structure

# Plan: {feature's name}

**PRD:**: $ARGUMENTS
**Date:** {current date}

## Implementation phases

### Phase 1: {name}
**Goal:** What it implements and gives
**Covers:** back-end / front-end / DB
**Tasks:**
- [] Task #1
  **Task's title**: ...
  **Task's description**: ...
- [] Task #2
  ...

**When ready:** Specific criteria

### Phase 2: {name}
...

## Rules how to break-up into phases:
- Each phase should provide working result
- Phases are independent, we could stop after each of them
- First phase as a minimalistic working prototype (Tracer bullet)
- No more than 5 tasks for one phase
- Back-end and front-end of one feature are different phases
- In each phase tests should be planned before implementation to cover the phase's functionality

## Rules
- Read PRD carefully, plan should cover all acceptance criteria
- Don't add tasks that are not in the PRD
- If PRD isn't complete, ask questions before creating plan