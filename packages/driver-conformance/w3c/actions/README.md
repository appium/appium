# W3C WebDriver Actions

**actions-draft-3** · [Current review status](review/review-status.json)

The sole WebDriver revision used here is the [23 December 2026 Working Draft, §15](https://www.w3.org/TR/2026/WD-webdriver2-20261223/#actions).
See [the pin](specification.json) for the exact URL, byte digest, retrieval date and fragment inventory.
The review unit is the [requirement catalog](requirements.json) together with its [vector files](expected/),
[schema](schema.json), [coverage](review/coverage.md) and [open questions](review/ambiguities.md).
No implementation or Web Platform Tests supplied expectations.

## Reading a case

Each file contains an array. IDs are stable within this corpus. Never reuse a retired ID.
A vector links directly to requirements and the union of their section and primary algorithm fragments.
Follow each requirement’s `also` list for supporting steps and table rows.
Resolve fragments against the pin. For example, T-K-003 links to R-K-004 for repeat,
R-K-006 for removal and R-S-012 for both inverses. Steps are numbered from one within
the cited algorithm. A named table or unnumbered definition replaces a step where applicable.

- **normative** identifies a requirement derived from explicit wording, guards or assignments.
  Per [§6.1](https://www.w3.org/TR/2026/WD-webdriver2-20261223/#algorithms), equivalent
  observable behavior suffices. No internal data structure or strategy is mandated.
- **implementation-defined** records a delegated choice. **unspecified** records a question
  the reviewed text leaves open. **insufficient-context** flags a missing or conflicting
  dependency. None supplies a mandatory value.

Each case starts independently. Assume an active session, completed navigation preflight
and an open, stable current context without a prompt unless the fixture states otherwise.
The command `context` field distinguishes open without a prompt, closed current context
and open with a notifying alert. It applies after the POST body guard and navigation
preflight. Assume ordinary JSON property reads and the safe integer bound in R-V-013.
Keep the session and top-level context fixed within a sequence. A seeded map is a logical
precondition. No assertion is made about reaching it through prior HTTP requests.

### Scope

| Scope | What to inspect |
| --- | --- |
| command | Ordered POST or DELETE requests to `/session/{session id}/actions`. Use the raw POST body verbatim. |
| processing | Only the indicated item processor with supplied parameters. |
| constructor | The source returned before registration. |
| coordinates | The returned pair or propagated origin error before the caller’s try. |
| duration | The computed duration without dispatch. **Never execute T-T-007 as a live request.** |
| dispatch | Enter the specified dispatch algorithm at the stated step with the processed items. |
| release-plan | The reversed undo list at §15.8 step 6, before dispatch. |
| release-tail | Reset and null result conditional on reaching §15.8 step 8. |

Only command cases model HTTP outcomes. Other cases use the request as input notation and
assert a local `result`. They cannot be converted to protocol tests by dropping the conditions.

A command with `localCase` leaves the HTTP outcome open. Its linked vector uses the same requests
and initial projection but has an independent, conditional scope. Never inherit its results
as HTTP expectations. The coverage report pairs these IDs. T-T-006 now compares only
the duration calculation, as does T-T-013 for the T-T-005 scenario.

In T-X-001, T-X-005 and T-X-008, `prefix.calls` lists logical invocations in extraction
and tick order through the coordinate call in scroll step 4. Compare `prefix.events` for
the completed key manipulation and `prefix.state` at that boundary, including the ordered
inverses. `globalFlags` is the OR across keyboards for the wheel invocation. In T-X-005
the releasing keyboard clears Shift while the other keeps it active. No wheel event,
rollback, final state or response follows from this comparison. T-X-002 and T-X-006 reach
wheel first. T-X-003 and T-T-005 encounter pause forwarding during extraction. In T-W-018
`assumeInitialAfterCompletion` makes the next request conditional on completion and the
supplied initial projection still holding. T-W-026 separately starts at local dispatch.

For dispatch, `entry.algorithm` and its one-based `step` specify the starting point.
The source arrays denote processed items grouped by zero-based index in source order.
Supply the mapped source subtype for pointer actions and use viewport for an omitted origin.
No source creation, validation or successful extraction is implied. Each `entry.resolved`
pair stipulates the local x and y at step 5 of that tick's pointerMove or scroll dispatch.
The viewport dimensions are CSS pixels. T-P-038 through T-P-041 check pointer addition,
viewport offsets, addition to a supplied `center` and propagation of an `originError`.
T-P-028 checks consistency with the previous position. Supplying the pair cannot prove
that the caller actually obtained it from the previous tick.
`closedBeforeTick` stipulates a closed context at the named tick's openness check.

T-V-041 through T-V-043 call the pause processor directly. In a `processedPause`
result, the string `"undefined"` denotes the specification value undefined.
In successful dispatch cases `result.data` is null. In T-P-021 and T-P-022 it projects the
returned action using the input subtype notation plus pointerType. Omitted optional fields
stand for undefined. T-P-023 and T-P-027 compare supplied attributes on down and move.
`buttons` is the resulting logical set, independent of any DOM bit mask.
T-X-016 exercises unequal source lengths without a pause or coordinate dependency.

In T-V-034 through T-V-040, `entry.element` supplies the box, availability and (when
needed) [in-view predicate](https://www.w3.org/TR/2026/WD-webdriver2-20261223/#dfn-in-view)
after element resolution. Apply the item defaults when reading omitted fields.
`result.scrollRequest` distinguishes an early exit from the logical request at
[scrollIntoView step 7](https://www.w3.org/TR/2026/WD-webdriver2-20261223/#dfn-dispatch-a-scrollintoview-action).
Compare its behavior and alignment only when required. No specific API call, resulting
page offset or DOM event sequence is required by this projection.

### Comparison rules

- `response` projects HTTP status and the successful `value` or the error name at
  `value.error`. For errors, require the fields in `stringFields` under `value` to be strings.
  Their text is implementation-defined. Headers remain outside the comparison.
- `events.kind = empty` means no logical input dispatch during the observed interval.
  `required` gives a minimum collection of distinct logical dispatches, matched by source,
  zero-based tick and listed properties. Array order adds no constraint. The event names are
  normalized labels for manipulations, including wheel and pointer operations. They do not
  enumerate browser callbacks, application effects or native event counts. Each known key
  manipulation contributes one required item. Compare its source flags after mutation.
  Omit keyUp altKey under R-M-003. Pointer and wheel flags come from global state at invocation.
  An unavailable observation is inconclusive.
- Process request steps serially. Earlier ticks precede later ticks. Within one tick,
  `order` describes only the indicated source invocation edges. A failed invocation can be
  an endpoint. Asynchronous completion and DOM delivery have no extra ordering here.
- `dispatch.failedAt` identifies the invocation that returned an error. `closedAtTick`
  instead records an openness failure before its first invocation. `notAttempted` lists
  every remaining action by zero-based tick and input sequence index, source ID and subtype.
  These actions must not be attempted. This does not constrain pending asynchronous work,
  additional DOM events or recovery of the earlier state.
- `tickMinimumMs` is indexed by tick. It records only the computed lower bound for completed ticks, excluding a failed tick. Zero
  allows elapsed time. Barrier conditions still apply. No timing tolerance, maximum
  delay or sampling schedule is prescribed. For each such tick, `completion` also requires
  no pending asynchronous waits from that invocation and enough event-loop turns to process
  its DOM events. A duration case links via `completionCase` to these conditional checks
  in T-T-015 (13 ms wheel) and T-T-016 (9 ms move). Neither requires eventual completion.
  In the timing cases `motionDurationMs` lists the durations passed to perform calls in
  invocation order. T-T-017 and T-T-018 distinguish explicit zero from inheriting 7 ms.
  No intermediate silence, event count, page displacement or completion order is inferred.
- `initial`, optional end-of-tick `transitions` and step-end `state` use a projection of
  the source map and ordered cancel list. Pressed arrays denote sets. Inverses retain
  source ID and key value or button, including duplicates. Omit queue internals and
  distinguish neither an absent map entry for the context nor an initialized empty state
  when both project to empty sources and inverses. `unchanged` compares against the
  start of that step. A `snapshot` replaces the projection. The last step gives final state.
- Explicit `unspecified`, `implementation-defined`, `insufficient-context` and
  `not-analyzed` outcomes have reasons and impose no assertion. The last marks work outside
  the analysis or scope of this case. Omitted optional properties are outside the projection.
  Never translate unknown outcomes to empty events, unchanged state or success.

## Reproduce the checks

From the repository root with workspace development dependencies installed, run

```sh
npm run validate -w @appium/driver-conformance
npm run validate -w @appium/driver-conformance -- --write-coverage
```

Run `npm test -w @appium/driver-conformance` for validation and isolated fixture mutations.
The first command is offline and rejects stale coverage. The second regenerates the mapping
after intentional edits. The schema uses JSON Schema draft-07. Its root validates one vector
file. The validator also checks the catalog, pin and review record via named definitions.

To check the original bytes and HTML IDs, run

```sh
source_file=$(mktemp)
curl -fsS https://www.w3.org/TR/2026/WD-webdriver2-20261223/ -o "$source_file"
npm run validate -w @appium/driver-conformance -- --source="$source_file"
```

A digest mismatch needs investigation. Do not update the pin to make verification pass.
The source HTML is external. Offline validation checks recorded fragments, named definitions and primary and supporting step ranges.
With `--source`, it also recounts ordered lists and rebuilds [the key lookup](keys.json)
from the normalized key, code and location tables in the verified HTML. Unnumbered
definitions, alternative lists without unique numbering and the meaning of citations
still require review. The validator checks selected logical invariants only.
It rejects unconditional successful command expectations that cross R-V-025 or R-V-026
in this draft. This is a limit on the evidence available for those expectations. It
does not predict a remote end failure. The validator carries derivable facts even when a
snapshot is omitted. A partial failure with earlier mutations supplies no recovery state.
For §15.5 key step 6, the validator counts single code points and performs no segmentation.
T-V-019 uses the only supported multi-code-point negative string, `ab`, with R-V-011 linked as a limitation
and this explicit suffix in `conditions` — `Assume "ab" consists of two code points and two separate grapheme clusters.`
Other multi-code-point strings, including printable ASCII, need separate evidence. T-V-020 uses
a numeric second value. In both examples, source processing step 11.3 propagates the error
through extraction step 4.1 and Perform Actions step 5 before step 6 can dispatch anything.
The existing key source is reused. No input or cancellation changes have occurred, including
for the earlier valid item. The §6.6 error table maps invalid argument to HTTP 400.

Duplicate source IDs within a tick are outside the matching model. A listed raw code is
checked against its row.
For the two matches for `<`, the draft does not select one. No code is required for that
ambiguous input and an unlisted raw key has undefined code.
A passing mutation suite checks the corpus tooling, not any remote end.

## Recording a decision

The [review policy](../../README.md#review-policy) applies to the entire corpus in one
transition. A draft has no decisions. A review can cover an unresolved question without
turning it into a behavioral requirement. The Git commit identifies the exact content
under the stable label `actions-draft-3`.

1. Review the full committed tree under `w3c/actions` at HEAD. Use the complete 40-digit
   lowercase Git SHA as `reviewedCommit`. Keep this commit as the first parent of the
   subsequent status-only recording commit. Never use the recording commit's own SHA.
2. Append exactly one [decision](schema.json) to [the ledger](review/review-status.json).
   Include a unique `id`, `previous` (null initially, then the first ID), `reviewer`
   (identity email or [Codex session ID](../../README.md#review-policy)), `role`, UTC `date` in `YYYY-MM-DDTHH:mm:ssZ` form, a substantive
   `reason`, `from`, `to`, and `reviewedCommit`. Repeat the exact `corpusRevision`,
   `specification` URL and `sha256` from the ledger. List every requirement and vector ID
   once in ascending ASCII order in `coveredIds`, including cases without assertions.
3. An `independent-reviewer` moves `draft` to `independently-reviewed`. Only after that
   change is committed may a different `acceptor` record a later transition from
   `independently-reviewed` to `accepted` against the reviewed state. Retain the entire
   first decision, including its original draft SHA. Set the aggregate and every record's
   `status` to the new value. Validate before and after committing.
4. Keep the first-parent history available. The validator checks the committed ledger
   prefix and compares the working corpus with each decision's parent and recorded tree.
   Only statuses and ledger appends may differ. Record arrays and the ledger compare as
   parsed JSON. Other files, including generated coverage, must stay unchanged.
   Content corrections require a fresh draft and review.

Draft copies work offline without Git. Checking a non-draft requires local Git history.
The validator compares reviewer emails case-insensitively with the authors of the reviewed
commits and rejects reuse across roles. It cannot authenticate identities, detect aliases,
establish independence from all contributors, or recover rewritten history. Verify those
facts and the authority of the decision separately against trusted history. The scripts
and tests are tooling outside the reviewed tree. No decision asserts native applicability.
