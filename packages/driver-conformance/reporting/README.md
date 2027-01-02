# Classify downstream Actions observations

Store a report in the consuming repository for one implementation revision and
configuration. Pin the [accepted export](../CONSUMING.md) first. Include the driver
and server versions or commits in `implementation` and the platform, mode, relevant
capabilities and observation method in `environment`. Split different configurations
or retries into separate reports. Preserve raw results, including failures.

Use the [JSON Schema](schema.json) and [synthetic example](example.json). Each row
addresses one vector ID, **one-based** request step and named expectation field.
Tick and source indices inside the expectation remain zero-based. Cite an observation
or a stable, redacted artifact in `evidence`. Explain the scope, conditions, limits
and any intentional policy in `reason`. Include a tracking issue when applicable.
A report cannot waive a failure, alter an expectation or change review status.

| Classification          | When to use it                                                                                                                                                                                         |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `conformant`            | The observation satisfies the entire named expectation under the vector's preconditions.                                                                                                               |
| `intentional-deviation` | A documented implementation policy deliberately differs from a defined expectation. Cite the policy and affected configuration.                                                                        |
| `platform-adaptation`   | A platform representation differs from the logical model. Explain the mapping, retained semantics and limits. A known violation of a required effect still needs a deviation or defect classification. |
| `unsupported`           | The implementation lacks the requested feature. Identify the unsupported operation.                                                                                                                    |
| `non-conformant`        | A comparable observation contradicts the expectation with no documented exception.                                                                                                                     |
| `unobservable`          | The expectation exists but the available evidence cannot establish it, including missing preconditions or incomplete observation.                                                                      |
| `spec-ambiguous`        | The accepted field is `unspecified` or has `insufficient-context`. Preserve its reason. An explicitly unspecified outcome may have no ambiguity in the wording.                                        |

Check the field first. Omit absent, `not-analyzed` and `implementation-defined`
fields, which supply no comparison. Keep any diagnostic observations about them
in the raw run log. Reserve `spec-ambiguous` for the two unresolved kinds above.
If a defined expectation itself looks wrong, retain the observed result and
propose a separately reviewed correction in this package.

Follow the [comparison rules](../w3c/actions/README.md#comparison-rules).
An HTTP match establishes only `response`. Report logical events, order, state,
algorithm results and timing independently. For example, a native cleanup event
may warrant a platform mapping note, but native event counts alone cannot prove
logical dispatch. A known missing logical invocation is a separate issue.
Omitted rows carry no verdict. Only `conformant` is a positive comparison, and
only for its field. Never count other labels or missing rows as passes.

## Check a report

From this workspace with development dependencies installed, run

```sh
node scripts/check-report.mjs reporting/example.json
```

Replace the example path with a downstream report. The command verifies the locked
export and acceptance, validates the schema, resolves each field and rejects duplicate
rows and invalid uses of unresolved outcomes. It prints counts by classification.
Exit zero means a structurally valid report, even when it contains failures. Reviewers
must still verify the evidence and policy rationale. No device, Git history, runtime
dependency or change to the trusted reader is required.
