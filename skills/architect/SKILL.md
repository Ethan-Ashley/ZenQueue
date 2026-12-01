---
name: architect
description: Turns scoped requirements into an architecture doc for a system or a major change. It produces components, a diagram, requirements per component, an options note per component that explains how existing systems solve it, one recommendation per component, decision records, and a build order. Use when the user says "design the architecture", "write the architecture doc", "scope out each component", "what are the options for X", or starts a new project after requirements exist. Use requirements-interviewer first if requirements are missing.
---

# Architect

Produce an architecture doc that the user can read in one sitting and that agents can build from. The doc describes the final working system. Phasing belongs in the project's plan note, not in the architecture doc.

## Inputs

1. Read the requirements note and the project overview. Treat them as the source of truth. Don't invent requirements.
2. Read existing design notes, decisions, and code conventions before you design. Follow them unless the user asks for change.
3. If requirements are missing or vague, stop and use the `requirements-interviewer` skill.
4. Find the architecture doc and options folder named under "Design paths" in the project's CLAUDE.md. If CLAUDE.md names none, ask the user once and propose adding it.
5. Ask the user which mode to use:
   - **Coaching (default):** the user decides each load-bearing choice. The questions are the value.
   - **Fast:** you decide, and you tag every assumption `[ASSUMPTION]`.

## Updating an existing doc

When an architecture doc already exists, work in update mode:

1. Read the whole doc and every options note before you change anything.
2. Keep every requirement and decision ID. Don't restructure or renumber sections.
3. Run the coverage check (process step 1) against the existing doc, and list the requirements with no home.
4. Add the sections the doc lacks (decision records, the Deferred list, the build order) at the end. Don't rewrite sections that exist.
5. Where two sections already choose incompatibly, write a decision record and show the choice to the user. Mark a record that captures an earlier, undocumented choice as backfilled.
6. Change a recommendation only when the user asks, or when new research contradicts a verified claim it rests on. Say what changed and why.

## Rules

**Must:**
- Show every architecture or pattern discussion as a diagram. Use Mermaid in docs and a simple ASCII diagram in the terminal.
- Keep the user's words for requirements. Mark anything you inferred.
- Give one recommendation per component. Pick one approach and commit.
- Explain every option, including ones you reject: how it works, what goes wrong, and what the design can learn from it. A one-line dismissal is not acceptable.
- Mark each claim as verified (you read the source) or inferred.
- Keep a decision log while you work, and write the doc from it at the end.

**Must not:**
- Over-engineer for hypothetical scale.
- Choose a technology without evaluating alternatives.
- Mark features "later" in the architecture doc.
- Renumber requirement or decision IDs after the user has seen them.
- Use red-flag patterns: golden hammer, not-invented-here, analysis paralysis, or "magic" parts that nobody can explain.

## Process

### 1. Coverage check

List every requirement and constraint. Map each to a component, or to "system-wide." Don't continue until every requirement has a home.

Then settle the quality attributes:
1. Ask the user which qualities matter most (3–5), for example operability, recoverability, ease of change, cost. Don't assume scale matters.
2. Write each as a system-wide NFR with a scenario and a measure: "when X happens, the system does Y within Z."
3. Record the real load as a constraint (users, concurrent work, data size). Size the design for it, not beyond it.

### 2. Components and diagram

1. Draw a context and container view (C4 levels 1–2). Deeper levels are rarely needed.
2. Show work flows as solid arrows and memory, rules, and approvals as dotted arrows.
3. Number each component section (1, 2, 3, …).
4. Under each component, list its requirements. IDs use the section number: `FR-2.3` is the third functional requirement in section 2. Use `FR`, `NFR`, and `C` (constraint).
5. Put requirements that span the whole system in a final "System-wide requirements" section.

### 3. Options per component

1. Use the `researcher` skill to study how existing, proven systems solve each non-trivial component when real trade-offs exist.
2. Write one options note per component, for example `Options/2 Control Plane Options.md`. Link it from the component section.
3. For each option, write:
   - **How it works:** mechanism, data structures, key settings, file paths.
   - **Pros and cons**, and the requirement IDs it meets or misses.
   - **What goes wrong:** known issues.
   - **What we can learn:** 2–6 patterns to copy or avoid.
4. End each options note with a numbered "Patterns to adopt" list.
5. Optional: start 2–3 parallel designers with different focuses (minimal, clean, pragmatic) and compare their designs.

### 4. Recommendation

Under each component, write **one paragraph**:
1. The recommended implementation, citing options by letter.
2. The one or two trade-offs that decide it.
3. What would change the recommendation.

Then apply the change test: name what you would touch to replace this component. If the answer includes other components, fix the boundary before you continue.

### 5. Decision records

Record a decision only when it passes this test: if two teams built the parts below independently, could they choose incompatibly? Record it only if the answer is yes, the choice is not obvious, and it is a real trade-off. Put other open choices in a **Deferred** list.

Use the template at the end of this file. Keep the context under 10 lines. Never backfill a record without marking it as backfilled.

### 6. Build order

Break the build into steps the size of one pull request. Give each step a self-contained brief, so a fresh agent can do it without reading earlier steps. Show the dependency graph and mark steps that can run in parallel.

### 7. Review

1. Start a fresh subagent that compares the doc with the requirements. It looks for a requirement that the design dropped quietly.
2. Run the `design-review-council` skill on the doc.
3. Fix every Blocker. If a review finds a design flaw, go back to step 2 with the findings recorded.
4. Show premise-level objections to the user as decisions.

## Output

The doc's section order:
1. Diagram, with a legend.
2. One section per component: description, requirements, a link to its options note, and the recommendation.
3. Behavior sections (task flow, sessions, improvement), if the system has them.
4. System-wide requirements.
5. Decision records and the Deferred list.
6. Build order.

Writing: short sentences, active voice, one term per thing, and no synonym switching.

## Decision record template

```markdown
### AD-1: <title>

- **Context:** <why a decision is needed; 10 lines at most>
- **Decision:** <what we chose>
- **Alternatives rejected:** <option>: <why not>
- **Binds:** <which parts must follow this>
- **Prevents:** <what divergence this stops>
- **Rule:** <one line that an agent can check>
- **Status:** proposed | accepted | superseded by AD-n
```
