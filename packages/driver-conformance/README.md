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
