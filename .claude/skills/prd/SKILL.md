---
name: prd
description: 'Creating PRD-document for a feature by a standard project structure. Using it when need to describe details for a new feature before implementing.'
---

# PRD Generator

Create PRD (Product Requirements Document) for next feature: $ARGUMENTS. Keep the name short, mentioning the feature, not the details.

Save the result in the file 'docs/prd-$ARGUMENTS.md' (use kebab-case).

If no folder /docs - create it.

## Document Structure

# PRD: {feature's name}

**Date**: {current date}
**Status**: Draft

## Goal
One-two sentences what and why user needs it.

## User stories
- User {Action} -> {Result}

## Scope
What feature consists of - specific list.

## Out of scope
What we don't do in this iteration.

## Technical limitations
Known limitations we should be aware of and keep in mind.

## Acceptance criteria
- [] Criteria #1
- [] Criteria #2

## Rules
- Write specifically, don't waste space.
- Acceptance criteria should be checkable and testable.
- Don't describe how to implement, just what and the purpose.
- If description is short then ask follow-up questions until you understand before the document is created.