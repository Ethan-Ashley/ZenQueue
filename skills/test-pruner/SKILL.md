---
name: test-pruner
description: Finds and removes redundant or low-value tests without losing protection. It counts test functions versus parametrized cases, groups tests by the behavior they guard, shrinks oversized case grids to boundary cases, merges duplicates, and proves every cut with a mutation check before deleting anything. Use when the user says "too many tests", "cut redundant tests", "prune the test suite", "why do we need N tests for X", or after an agent added a large edge-case file on top of existing tests.
---

# Test pruner

Keep every test that catches a bug nothing else catches. Cut the rest. A smaller suite that guards the same behavior is easier to read, faster to run, and cheaper to change.

## Rules

- **A cut needs proof.** For each behavior that loses tests, name the test that still guards it, and show that test fails when the behavior breaks (step 3). No proof, no cut.
- **Count behaviors, not cases.** A parametrized test with 60 cases is one test. Report both numbers, so the user sees where the bulk comes from.
- **Keep boundary cases, drop interior ones.** For a grid, keep one case per equivalence class plus each boundary: empty, minimum, the limit, one over the limit, and any special input that sits on the boundary (for example a multi-byte character at a cut point).
- **Protect what matters most.** Security invariants, data-loss guards, and regression tests for a past bug (named in a comment or test name) stay unless an equal test remains. Never cut tests that need real hardware or services (integration or PC-only tests) for speed.
- **Don't change production code.** Only test files change. If pruning reveals a real gap, report it.
- **Apply without asking, unless the user asked to review first.** The mutation checks are the safety net, so the proposal table goes into the result, not into an approval step.

## Process

### 1. Inventory

1. Collect the tests (`pytest --collect-only -q`, or the runner's equivalent). Count test functions and cases per file.
2. List the parametrized tests with the most cases.
3. Group the tests by the behavior they guard. Use the test name, its comment, and its assertions. One behavior per line, for example "the token never appears in a log line".

### 2. Classify each group

Mark each test or case with one verdict:

- **Keep:** the only guard for its behavior, or a boundary case.
- **Shrink:** a grid larger than its equivalence classes and boundaries need. Give the cases to keep.
- **Merge:** two tests check the same behavior with the same kind of input, often across two files written by different authors. Keep the clearer one.
- **Drop:** the test can't fail (it asserts a constant or its own setup), restates the implementation line by line, or checks a detail no caller relies on.

### 3. Prove each cut

For every behavior that loses a test:

1. Name the remaining test that guards it.
2. Break the behavior in the production code on purpose (one small edit, for example remove a check or flip a condition).
3. Run only the remaining tests for that behavior. At least one must fail.
4. Restore the code. Confirm with `git diff` that production code is unchanged.

If no remaining test fails, the cut is wrong: keep the test, or keep one case from the grid.

### 4. Propose

Show one table before any edit:

| File | Test | Cases before → after | Verdict | Remaining guard | Mutation check |
|---|---|---|---|---|---|

Then give the totals: functions and cases before and after, per file and overall. If the user asked to review first, stop here and wait.

### 5. Apply and verify

1. Edit only the test files in scope.
2. Run the full suite. Report passed, failed, and skipped counts before and after.
3. Write one line per file into the commit message: what was cut and why.
