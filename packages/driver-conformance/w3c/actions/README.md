# W3C WebDriver Actions

**Draft · actions-draft-2 · independent review pending**

The sole WebDriver revision used here is the [23 December 2026 Working Draft, §15](https://www.w3.org/TR/2026/WD-webdriver2-20261223/#actions).
See [the pin](specification.json) for the exact URL, byte digest, retrieval date and fragment inventory.
The review unit is the [requirement catalog](requirements.json) together with its [vector files](expected/),
[schema](schema.json), [coverage](review/coverage.md) and [open questions](review/ambiguities.md).
No implementation or Web Platform Tests supplied expectations.

## Reading a case

Each file contains an array. IDs are stable within this corpus. Never reuse a retired ID.
A vector links directly to requirements and the union of their section and algorithm fragments.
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
Keep the session and top-level context fixed within a sequence. A seeded map is a logical
precondition. No assertion is made about reaching it through prior HTTP requests.

### Scope

| Scope | What to inspect |
| --- | --- |
| command | Ordered POST or DELETE requests to `/session/{session id}/actions`. Use the raw POST body verbatim. |
| processing | Only the indicated item processor with supplied parameters. |
| constructor | The source returned before registration. |
| coordinates | The pair returned by the origin calculation before any caller tries to unwrap it. |
| duration | The computed duration without dispatch. **Never execute T-T-007 as a live request.** |
| dispatch | Enter the specified dispatch algorithm at the stated step with the processed items. |
| release-plan | The reversed undo list at §15.8 step 6, before dispatch. |
| release-tail | Reset and null result conditional on reaching §15.8 step 8. |

Only command cases model HTTP outcomes. Other cases use the request as input notation and
assert a local `result`. They cannot be converted to protocol tests by dropping the conditions.

A command with `localCase` is an open question. Its linked vector uses the same requests
and initial projection but has an independent, conditional scope. Never inherit its results
as HTTP expectations. The coverage report pairs these IDs. T-T-006 now compares only
the duration calculation, as does T-T-013 for the T-T-005 scenario.

For dispatch, `entry.algorithm` and its one-based `step` specify the starting point.
The source arrays denote processed items grouped by zero-based index in source order.
Supply the mapped source subtype for pointer actions and use viewport for an omitted origin.
No source creation, validation or successful extraction is implied. Each `entry.resolved`
pair stipulates the local x and y at step 5 of that tick's pointerMove or scroll dispatch.
The viewport dimensions are CSS pixels. T-P-038 checks the arithmetic separately.
`closedBeforeTick` stipulates a closed context at the named tick's openness check.

T-V-041 through T-V-043 call the pause processor directly. In a `processedPause`
result, the string `"undefined"` denotes the specification value undefined.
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
  `value.error`. Compare only specified fields. Error text and stack traces have no fixed strings.
- `events.kind = empty` means no logical input dispatch during the observed interval.
  `required` gives a minimum collection of distinct logical dispatches, matched by source,
  zero-based tick and listed properties. Array order adds no constraint. The event names are
  normalized labels for manipulations, including wheel and pointer operations. They do not
  enumerate browser callbacks, application effects or native event counts.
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
  delay or sampling schedule is prescribed.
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
The source HTML is external. Offline validation checks the recorded anchors and primary numbered step ranges.
With `--source`, it also recounts ordered lists in the verified HTML. Unnumbered
definitions, alternative lists without unique numbering and the meaning of citations
still require review. The validator checks selected logical invariants only.
It rejects unconditional successful command expectations that cross R-V-025 or R-V-026
in this draft. This is a limit on the evidence available for those expectations. It
does not predict a remote end failure. Repeat checks cover ordinary keys and the
specific private-use mappings used here. Unknown mappings do not supply a pressed set.
A passing mutation suite checks the corpus tooling, not any remote end.
See the [review policy](../../README.md#review-policy). This draft schema deliberately permits only
an empty decision history and a draft aggregate. Introduce a reviewed decision format as part of
the independent review, binding each decision to an immutable corpus commit and this pin.
