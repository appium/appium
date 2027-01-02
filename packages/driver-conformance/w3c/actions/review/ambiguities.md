# Independent review queue

The [pin](../specification.json) applies throughout. The following questions limit the
[draft mapping](coverage.md). A coverage link can refer to a premise or an unresolved issue.
See the [decision ledger](review-status.json) for the current status. Open questions survive a review.

## Highest priority

1. **Registration and pointer identity** — R-S-004, R-S-005, R-S-022, R-V-024.
   [Get or create](https://www.w3.org/TR/2026/WD-webdriver2-20261223/#dfn-get-or-create-an-input-source)
   returns a new source without calling add. Dispatch requires an existing map entry. The
   pointer subtype is omitted on the creation path despite the later subtype comparison.
   Step 2 separately rejects an existing pointer. Review T-S-004 as a literal reading.
   T-S-017 is a question with no assertable outcome. Successful command fixtures use
   pre-existing sources where required. Pointer item and dispatch cases bypass source resolution.
   No cross-command pointer continuity or duplicate-ID policy is established.
2. **Release** — R-S-015 through R-S-018. [§15.8](https://www.w3.org/TR/2026/WD-webdriver2-20261223/#release-actions)
   acquires a queue token and then invokes dispatch, which also waits for a token.
   The undo list is flat, whereas dispatch iterates ticks of items. Check whether either
   operation is defined elsewhere. T-S-009 through T-S-012 isolate planning and the
   conditional reset. Neither a hang nor an unconditional successful release is asserted.
   Full release, repeated release, release after failure and subsequent fresh input remain open.
3. **Cancellation and errors** — R-P-013 through R-P-015, R-S-020, R-X-003.
   The named pointerCancel processor has no corresponding algorithm in §15.5.
   The dispatch text also uses pointerType without an explicit local binding. T-P-035
   checks only the cancellation manipulation, with cleanup unspecified. Review inverse
   accumulation on repeated downs, explicit ups and propagation at tick boundaries.
   T-P-036, T-X-009 and T-X-015 retain earlier dispatch facts without inferring recovery.
   T-X-014 and T-X-009 forbid later same-tick invocations. T-P-036 and T-T-014 cover
   later ticks and closure before dispatch, respectively.
4. **Key semantics** — R-V-011, R-K-005, R-K-009, R-M-003. The draft questions the unit
   for a key string. T-V-019 assumes two code points and two separate grapheme clusters
   in `ab`. The fixed text references external cluster boundaries but does not establish
   this split. R-V-011 limits the case. T-V-020 uses a number for the second value so
   that rejection does not require segmentation. Multi-code-point graphemes, surrogate edge cases and composition
   remain untested. The unpressed keyUp exits without an explicit result. T-K-004 stops
   there. The keyUp event table reads altKey from a source defined with alt. Omit that
   field even when Alt is released. Review both sides of a modifier held simultaneously
   before extending the single-source normalized set model.

5. **Successful processor results** — R-V-025. [Try](https://www.w3.org/TR/2026/WD-webdriver2-20261223/#dfn-try)
   extracts success data. The [source loop](https://www.w3.org/TR/2026/WD-webdriver2-20261223/#dfn-process-an-input-source-action-sequence)
   tries processors that themselves return the result of trying pause or scrollIntoView.
   An implicit extra success wrapper is unclear. This leaves earlier validation errors intact.
6. **Coordinate return** — R-V-026. [Origin step 2](https://www.w3.org/TR/2026/WD-webdriver2-20261223/#dfn-get-coordinates-relative-to-an-origin)
   returns a bare pair while the move and scroll callers use try in step 4. Treat the
   pair at step 5 as supplied. The arithmetic and bounds are independently checkable.
   The [coverage mapping](coverage.md) identifies each unresolved command and local case.

## Dependencies and remaining coverage

- The five unmapped normative entries are R-V-015 (element origin), R-K-008 (trusted
  browser events), R-S-021 (top-level context isolation), R-V-023 (known element) and
  R-V-024 (pointer subtype comparison). See [coverage](coverage.md) for unlinked choices
  and unknowns. Validation checks the presence of normative links, not their logical force.
- R-V-013 uses the [ECMAScript 2015 safe integer limit](https://262.ecma-international.org/6.0/#sec-number.max_safe_integer)
  referenced by the draft as an assumption. The external definition has not been independently checked. Recheck the §6.1 own-property shorthand against ECMAScript
  descriptors, especially for null, arrays and malformed sequence objects. These cases
  are not comprehensively enumerated. Numeric conversion, fractional coordinate storage,
  every special-key table row and all optional pointer field combinations remain incomplete.
- Browser cases require an explicit viewport, an element store or a prompt handler as indicated.
  Review reference-object versus identifier handling in §15.1 and §12, stale elements,
  in-view center rounding, frame coordinates and CSSOM View scrolling. T-V-034 through T-V-040
  stipulate resolution and check the scroll request. Its effects are outside those cases.
- UI Events, Pointer Events, HTML event-loop processing, CSSOM View and Unicode segmentation
  have no independent pins here. Browser trust, optional keyPress behavior, hardware
  defaults, interpolation, prompt variations and asynchronous interleavings need further
  analysis. T-T-006 and T-T-013 compute maxima without dispatch. For a positive duration the
  approximation precision and termination when the ratio exceeds one remain unclear.
  T-T-015 through T-T-018 inspect successful completion only. R-W-005 and R-W-006 do
  not yet cover the last residual increment after a subdivided scroll. R-P-016 and R-W-006
  leave the interpolation schedule open. The corpus does not exhaust navigation, concurrent
  sessions, or command routing failures.
- Review numeric bounds and exact step numbers against the retrieved HTML before acceptance.
  No driver evidence should resolve these issues.

## Limits of the revised comparisons

- R-S-010 and T-S-014 through T-S-016 follow the minimum unused ID algorithm.
  The pointer source table describes positive IDs yet reserves 0 and 1 for mouse.
  Mouse zero is an allocation result or supplied premise. Non-mouse fixtures exclude
  both reserved IDs. The same table describes unsigned coordinates while R-P-005
  accepts Number offsets and move step 7.3 assigns coordinates directly. T-P-022
  does not establish a rounding rule.
- R-M-004 is exercised for modifier flags. T-X-004 and T-X-016 establish independent
  repeat, leaving the global pressed union untested. R-K-002 has two code rows for
  `<`. T-M-003 retains the keyUp altKey omission. R-K-008 requires separate browser
  evidence. R-V-002 and R-V-016 projections omit header checks and message contents.
- T-X-001, T-X-005 and T-X-008 stop at R-X-005. T-X-010, T-X-013 and T-X-015
  supply the success pair locally. T-X-009 and T-P-036 do not define post-error
  recovery. T-W-018 cannot establish unconditional continuation. T-W-025 tests
  R-W-008 selection with a processed pause and leaves R-V-025 unresolved.
- T-P-038 through T-P-041 isolate R-P-007. T-P-040 and T-P-041 take the center
  or callback error as input. R-V-015 and R-V-023 remain outside those checks.
  T-V-034 through T-V-040 still assume the box and visibility facts. The validator
  checks structural citations and selected evidence links. It cannot establish the
  meaning or sufficiency of prose such as R-X-003 without review.

## Native applicability

All vectors mark native applicability as unassessed. The catalog distinguishes protocol,
logical and browser evidence. A logical projection can require internal observation and may
only be indirectly testable. A browser event target, trusted DOM event, CSS pixel, focus
model or event-loop barrier has no automatic native counterpart. No app text, scroll offset,
gesture recognition, synthesized event count or OS scheduling is asserted.

A future Appium contract would need to define supported source types, input-state ownership
and reset across context changes, coordinate units and origins, observability of modifiers
and button state, timing measurement and error translation. Those decisions require separate
review. They cannot change a WebDriver expectation to fit a driver.
