# @appium/driver-conformance

This private workspace collects draft expectations derived from published specifications.
Start with [W3C WebDriver Actions](w3c/actions/README.md). Each specification area owns
its pin, requirements, schema, vectors and review record. There are no driver imports,
adapters or production entry points.

Run `npm run validate -w @appium/driver-conformance` from the repository root.
A passing check establishes internal consistency only. It says nothing about a driver's behavior.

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
and its documentation. The original draft remains the first parent. The validator
checks the reviewed content against that parent and freezes the new format at recording.
