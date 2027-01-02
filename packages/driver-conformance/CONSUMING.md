# Consuming the accepted Actions corpus

A driver repository needs Git for retrieval, a SHA-256 implementation and a JSON reader.
Keep the private workspace out of the driver's dependencies. No Appium code needs to run.

## Trusted inputs

Copy the [lock](w3c/actions.lock.json) into the consuming repository through its review
process. Pin it independently of the downloaded files. Its SHA-256 is
`03d8b2361918cd5287ad9f00328dcb99b14e4d4e08e71b3409b921574aff1d84`.
A hash cannot authenticate a replacement lock supplied alongside replacement data.

| Identity | Value for `actions-draft-3` |
| --- | --- |
| Accepted Git commit | `2376fd976209a95ad8c5c9cb092b18c345b2f3c9` |
| Corpus SHA-256 | `a3ce6cee563160e211f87081bb24af31d8b1db602c37800e57d22046e18c21c0` |
| Review ledger SHA-256 | `b001c8ec4f966c94d1d5b41e2933b0a19d68c72d7dbee90fe9aba624b66da46b` |
| [W3C WebDriver WD 2026-12-23](https://www.w3.org/TR/2026/WD-webdriver2-20261223/) HTML SHA-256 | `729cc96f421d7d65fee992b67010e898d1eca2e5b071a46ff601daf8f8de5726` |

## Standalone Node.js reader

The optional [reader](scripts/consumer.mjs) uses only Node built-ins. Review and pin
the reader separately from both the lock and the data. Keep the local reader and
the reviewed lock outside the export. Treat the reader as executable test tooling.
Do not load code from the export. Other languages can use the contract below.

Copy the reviewed reader and lock into your test workspace. With Git and tar available,
run the following in an ES module. Choose a new output directory with an existing
parent. Retrieval fails if the destination already exists.

```js
import {fetchActions, loadActions} from './consumer.mjs';
import lock from './actions.lock.json' with {type: 'json'};

const distribution = 'd7b0d38b3d4fe444be5ee6a93882cf94f0ff4512';
fetchActions(distribution, './actions', lock); // One-time network operation.

// On every test run, including offline reruns
const {requirements, vectors} = loadActions('./actions', lock);
const vector = vectors.find(({id}) => id === 'T-V-003');
```

Retrieval checks the exact Appium commit and extracts only regular data files.
Both operations verify the manifest, ledger, pinned specification, records, requirement
references and review chain. They return data parsed from the same bytes that were hashed.
They do not run the authoring schema validator or audit Git ancestry. An offline copy
proves content identity against the trusted lock. Its original retrieval SHA cannot
be inferred from those bytes.

For a small HTTP example, select T-S-001 and T-V-001 through T-V-011. Run each in a
fresh open session with no prompt and an idle queue. Preserve the JSON body, including
scalar 7. Compare the status and the present success value or error code and required
string fields. A driver owns session setup, cleanup, transport and reporting. An HTTP
match leaves logical events, state, timing and native applicability unassessed.

## Retrieve only the data

In an empty directory, use the full commit ID. The lock was added after acceptance and
lives outside this subtree. Keep the export in a fresh directory, separate from checkout
metadata and consumer output.

```sh
set -eu
sha=2376fd976209a95ad8c5c9cb092b18c345b2f3c9
git init -q source
git -C source remote add origin https://github.com/appium/appium.git
git -C source fetch --no-tags --depth=1 --filter=blob:none origin "$sha"
test "$(git -C source rev-parse FETCH_HEAD)" = "$sha"
git -C source -c core.autocrlf=false archive --format=tar --output=../actions.tar "$sha:packages/driver-conformance/w3c/actions"
mkdir actions
tar -xf actions.tar -C actions
```

If that commit is no longer served, use a retained archive or another immutable commit
containing the identical export. Record the actual retrieval SHA separately and enforce
the same trusted digests. Never follow a moving branch as a substitute.

## Compute `appium-corpus-v1`

1. Enumerate **all** regular files recursively under `actions/`. Reject symbolic links,
   special files and nonportable paths. Paths are case-sensitive relative names, using
   ASCII letters, digits, dot, underscore, hyphen and slash as directory separator,
   without a leading slash or `./`. Empty directories, modes and timestamps are ignored.
2. Require exactly one `review/review-status.json`. Hash its raw bytes independently and
   match `ledgerSha256`. Exclude only this path from the corpus manifest.
3. Sort the remaining paths in ascending unsigned ASCII byte order. Hash each file's
   exact bytes, including whitespace, line endings, final newline and record `status`.
   There is no JSON normalization. Treat text as UTF-8 when reading it.
4. For each path append one line to an initially empty byte string. Each line is the
   lowercase hexadecimal SHA-256 of the file, two ASCII spaces, the relative path and
   one LF byte. SHA-256 of this complete string, in lowercase hex, must equal
   `corpusSha256`. A file addition, deletion, rename or edit changes the manifest.

The 15 manifest paths in this revision are

```text
README.md
expected/input-state.json
expected/keyboard.json
expected/mixed-input.json
expected/modifiers.json
expected/pointer.json
expected/timing.json
expected/validation.json
expected/wheel.json
keys.json
requirements.json
review/ambiguities.md
review/coverage.md
schema.json
specification.json
```

This freezes the reviewed interpretation, including generated coverage and the pin.
The lifecycle transitions change the bytes and therefore the identity. The separate
ledger binds the decisions and their report hashes. Neither file set contains the lock.
Tooling, package metadata and the external HTML are outside both hashes.

## Check acceptance before using a case

Reject mismatches before consuming any vectors. Read `specification.json` and the ledger
as JSON. Match the pinned URL and HTML digest above, the lock's revision, and aggregate
`accepted` status. Require the ordered transitions `draft → independently-reviewed → accepted`
with distinct reviewers, linked decision IDs and matching revision and specification.
Read the arrays in `requirements.json` and `expected/*.json`. Check unique IDs, all
record statuses and the complete sorted ID list against each decision's `coveredIds`.
Resolve vector requirement IDs against the catalog. The trusted ledger digest binds
the exact decision details, including reviewed commits and dates.

Keep each vector's starting assumptions and ordered steps together. For example,
`T-K-001` models an HTTP success and `T-V-001` an error. `T-S-017` leaves a command
unresolved. `T-P-038` checks only coordinate calculation and `T-T-006` only duration.
A local result cannot establish an HTTP outcome. Preserve observation limits and
unknowns. See the [case format](w3c/actions/README.md#reading-a-case) before interpreting
any assertions. Record the commit, digests and vector IDs with downstream results.

## Report observations

Use the optional [downstream report format](reporting/README.md) to explain a match,
a difference or a limit on observation. Preserve the raw result and reference the
original vector. Never add reports to the export or modify the trusted lock.

## Migration and evidence

The lock is a retrospective checksum of the accepted export. No prior decision asserted
this new digest. The [ledger](w3c/actions/review/review-status.json) and all 15 other
files retain their exact bytes from the acceptance commit. The optional
[history audit](README.md#validation) compares that commit byte for byte, verifies its
first parent `f1be67387b922367db637c96aa06810ae30b5f3d` and the original draft
`65af1eb8468c608729898fea084e7099278d54cf`, and checks the prior decisions,
status changes and original reviewer-format migration. It does not establish ancestry
of a later distribution commit, authenticate reviewers or retrieve private reports.

Default validation trusts the lock and explicitly leaves Git provenance unchecked.
If historical verification is required, require a successful `--history` run using
the current tooling. A matching export alone cannot establish history. Changes to
expectations require a fresh draft and decisions before issuing a new lock.
