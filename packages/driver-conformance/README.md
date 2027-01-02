# @appium/driver-conformance

This private workspace collects behavioral expectations derived from published specifications.
Start with [W3C WebDriver Actions](w3c/actions/README.md). Each specification area owns
its pin, requirements, schema, vectors and review record. There are no driver imports,
adapters or production entry points.

Use the [portable consumption contract](CONSUMING.md) and [trusted lock](w3c/actions.lock.json)
for `actions-draft-3`. An optional [standalone reader](CONSUMING.md#standalone-nodejs-reader)
retrieves a fixed export and validates cached data offline. The original [Actions notes](w3c/actions/README.md) remain frozen
with the corpus. Their Git instructions describe the original recording workflow.

Drivers can [classify observations](reporting/README.md) separately for each step and
field. Keep reports with the implementation. The format and synthetic example are
outside the accepted export.

## Validation

Run these commands at the monorepo root with workspace development dependencies installed.

```sh
npm run validate -w @appium/driver-conformance
npm run validate -w @appium/driver-conformance -- --history
npm test -w @appium/driver-conformance
```

- Default validation checks the locked accepted export, schema, decision chain, citations,
  selected invariants and generated coverage. It never calls Git. For an extracted package
  with Ajv installed, use `node scripts/validate.mjs`. An optional `--source=path/to/spec.html`
  also verifies the original W3C bytes, anchors, steps and keyboard tables.
- `--history` additionally checks the original acceptance commit and both reviewed snapshots
  in the local Git object store. It looks up the recorded commits directly, independent
  of the current branch. Exit 0 confirms both checks. Exit 1 indicates invalid data or
  contradictory evidence. Exit 2 means Git evidence is unavailable, including when a
  shallow boundary hides a parent. No missing history is treated as verified.
- Use `--candidate` only when authoring a new revision in isolation. It skips the accepted
  lock and retains the original first-parent checks for pending and recorded transitions.
  Only draft candidates may regenerate coverage with `--candidate --write-coverage`.
  Candidate validation cannot establish acceptance or be combined with `--history`.

After a merge, rebase or squash, the original objects may or may not remain available.
For historical verification, keep a full copy of the original branch or fetch the original
acceptance commit and its ancestors into a full checkout at the original package path.
A transformed history cannot substitute for the original evidence. Retain the original
objects independently if the hosting service might prune them. Validation establishes
no driver's conformance.

## Review policy

Each requirement and vector starts at **draft**. A separate reviewer may advance it to
**independently-reviewed**. Only a subsequent acceptance decision can mark it **accepted**.
Record the reviewer, date, decision, pinned specification URL and digest, and immutable corpus
revision for each transition. Freeze accepted content at a commit. Driver work must cite that
reviewed commit and the specification pin. A discrepancy should open a proposed correction here
for fresh review. Never change an expectation locally to match an implementation.

Both roles support human reviewers (an email string) and independent Codex sessions
(a `reviewer` object with a single `codexSessionId` field containing a lowercase UUIDv7).
Use a different reviewer for each role. Check the session's report, target commit,
covered IDs and recommendation against the complete revision before recording a decision.

For Codex acceptance, use the independent session that evaluated the committed
**independently-reviewed** revision. An authorized maintainer must explicitly adopt
its recommendation. Record that authorization and the basis for acceptance in `reason`.
The session ID attributes the assessment. It cannot authenticate the session or prove
its independence from contributors. Verify independence and authority separately.

The first Actions session-based decision also migrates the email-only reviewer field
and its documentation. The original draft remains the first parent. Historical verification
checks the reviewed content against that parent and freezes the new format at recording.
