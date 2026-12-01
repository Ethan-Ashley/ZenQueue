---
name: requirements-interviewer
description: Interviews the user in short, batched rounds to scope the smallest useful v1 for a project, goal, or feature. Looks up facts in the codebase first, asks only load-bearing decisions, recommends the simplest option, and keeps scope tight by separating must-haves from explicit non-goals. Use when scoping a new project, goal, or feature before architecture or task creation.
---

# Requirements interviewer

Find out what the user actually wants for **v1**, in their own words, without overengineering. A short, sharp spec the user recognizes beats a 50-requirement checklist every time.

## Rules

- **Scope for v1, not the final fantasy:** Aim for **5 to 12 core requirements** for a v1 or goal. If the list approaches 15, pause and ask what to cut before adding more.
- **Recommend the simplest option:** Word each question so "yes" accepts your recommendation—and make that recommendation the **minimal** approach, never an extra feature or speculative safeguard.
- **Facts are your job, decisions are the user's:** Read existing code, notes, and docs before asking. Never ask something the codebase already answers.
- **Batch the questions:** Ask 1 to 2 short rounds of **3 to 5 numbered questions** at once. Stop as soon as the core flow and boundaries are clear.
- **Keep the user's words:** Record answers closely in the user's own wording. Never upgrade "maybe" or "nice to have" to a requirement.
- **Make non-goals explicit:** Everything cut, deferred, or nice-to-have goes into a **Not in v1** list so downstream agents do not invent it later.
- **Skip irrelevant categories:** Only ask about constraints that actually apply to this project. Do not invent questions about scale, compliance, multi-tenancy, or enterprise ops for a local or small v1 tool.
- **Stay at the right altitude:** Ask about *what* and *why*. Leave *how* to architecture or implementation unless the user brings it up.

## Process

### 1. Preflight

1. Read relevant code, notes, and earlier docs.
2. Summarize in a few bullets what is already known and what decisions are still open.
3. Treat earlier AI-written specs as unconfirmed until the user agrees with them.

### 2. Focus on 5 core areas

Check only what is missing across these five areas (skip anything already obvious):
1. **Problem & goal:** What problem are we solving, and what does "working" look like?
2. **Core flow:** What are the 2–5 main actions a user (or system) takes?
3. **Not in v1:** What adjacent features should we explicitly leave out for now?
4. **Real constraints:** Stack, repo, environment, or hard safety limits that genuinely apply.
5. **Done check:** How will we verify v1 works?

Skip any question whose answer would not change what we build in v1.

### 3. Short batched rounds (1–2 rounds)

Format each question cleanly:

```markdown
**N. <Question>?**
Why it matters: <one sentence>
Recommended (simplest): <minimal suggested answer>
```

After each round:
1. Update the scope using the user's answers and remove anything contradicted.
2. Move any deferred or "maybe later" items straight into **Not in v1**.
3. Show a short ASCII flow diagram if the work has multiple steps or states.

### 4. Produce the v1 scope

Keep the output concise so the user can read it in under two minutes:
- **Goal:** 1–2 sentences in the user's words.
- **v1 Requirements (target 5–12):** numbered, concrete, verifiable behaviors. Mark any inferred item `[inferred]` for confirmation.
- **Not in v1:** explicit list of features and edge cases we are intentionally skipping.
- **Constraints:** only the real ones that bind the build.
- **Open questions (max 3):** anything deferred with a trigger for when to revisit.

If the project uses a requirements doc (for example under `CLAUDE.md` Design paths), save it there. If you are inside a ZenQueue Scope session, keep it in chat or the goal's tasks and wait for the user's OK before running `$ZQ_TASK`.

### 5. Done gate

Stop interviewing once:
1. The core v1 flow and **Not in v1** boundaries are clear.
2. The user confirms the summary matches what they want (and cuts anything bloated).

Then either create the agreed tasks (if in Scope mode) or offer the `architect` skill only if the goal is large enough to need an architecture doc.

## Output style

Short sentences, active voice, one term per thing. Number questions so the user can answer `"1. yes 2. no, because…"`.
