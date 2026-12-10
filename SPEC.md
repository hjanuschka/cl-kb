# git cl-agent-kb -- Spec

Status: draft. Targets v0.1 "prove the loop", then v0.2 "all mechanical
rules on real CLs".

## Goal

Run the public Chromium Code Review Agent knowledge base against a diff
or a Gerrit CL from the command line, and print the same kind of
"Please fix this WARNING reported by Chromium Code Review Agent: ..."
findings the bot posts on Gerrit. Fix before upload instead of after.

Non-goals: fixing anything automatically, posting to Gerrit, importing
the internal KB, re-implementing the agent's full prompt stack.

## KB source

- Root: a Chromium checkout's `agents/knowledge_base/rules/`
  (resolved via `--src <chromium/src>`, else `$CHROMIUM_SRC`, else walk
  upward from `$PWD` looking for a sibling of `DEPS`).
- Public subset only. If a referenced rule file does not exist
  (internal), skip with a log line.

### Rule file

Markdown with YAML front matter:

```
---
name: general/<slug>          # stable id used in output
rubric: design|safety|idiom|naming|...
severity: must_fix|should_fix|nit
---

**Rule.** <guidance>

**Why.** <rationale>

## Examples
Bad: ```...```  Good: ```...```
```

Parser: hand-written. Pull the front matter, keep the body verbatim as
the agent system prompt input. No other YAML keys are required; extra
keys pass through untouched.

### Dispatch (`COMMON_METADATA`)

Each rules subdirectory (e.g. `rules/general/cpp_modern_idioms/`) has a
sibling `COMMON_METADATA` in **protobuf text format**:

```
agentic_review {
  capability_groups {
    path_expression: "(?:.*/)?[^/]*\\.(?:h|hpp|cc|cpp|mm)"
    content_patterns: "\\bHeapArray\\b"
    rules: "agents/knowledge_base/rules/general/.../prefer-heap-array-...md"
  }
  capability_groups {
    # no path_expression -> CL-wide (fires once per CL, not per file)
    rules: "agents/knowledge_base/rules/.../delete-empty-files-from-repository.md"
  }
}
```

Parser: small protobuf-text reader, scoped to what the KB uses --
unquoted identifier keys, string values, nested `{ ... }` blocks,
repeated `rules`/`content_patterns`. No external .proto dependency.

Match semantics per `capability_groups` block:
- `path_expression` (optional): regex over the repo-relative file path.
  Absent = CL-wide rule.
- `content_patterns` (0..N, AND): regex over current file content.
- A rule file listed in the block applies to each file that satisfies
  all of the above.
- CL-wide rules get the full diff + the list of changed files as input.

## Input modes

### 1. Local diff (default)

- `git cl-agent-kb` -> `git diff @{upstream}...` (branch vs upstream).
- `--staged` -> `git diff --cached`.
- `--worktree` -> `git diff`.
- `--range A..B` -> explicit range.

### 2. Gerrit CL mode

`git cl-agent-kb --cl 1234 [--from PS1] [--to PS2]`

- Resolve host/project/ref from Gerrit REST
  (`<host>/changes/<id>?o=CURRENT_REVISION`). Host defaults to
  `chromium-review.googlesource.com`; `--host` overrides.
- Fetch needed patchset refs into the local repo without checking them
  out:
  `git fetch <remote> refs/changes/NN/1234/PS:refs/cl-agent-kb/1234/psN`.
- Defaults:
  - `--to` = latest patchset
  - `--from` = parent of `--to` (single-PS review)
- Diff = `git diff <from> <to>`.
- File contents for rule matching come from the `<to>` tree
  (`git show <to>:<path>`), not the working tree. The agent evaluates
  the CL as proposed, not whatever the local checkout happens to be.
- Auth: anonymous HTTPS works for public CLs. For private Gerrit use
  the existing remote credentials. No new auth plumbing in v0.1.

### Normalized pipeline input

Both modes produce one struct:

```ts
interface CLContext {
  label: string;             // "local:HEAD~..HEAD" or "cl:1234 ps1..ps3"
  files: Array<{
    path: string;            // repo-relative
    newContent: string;      // post-image full text (may be "" if deleted)
    hunks: Array<{ oldStart: number; newStart: number; patch: string }>;
    status: "A" | "M" | "D" | "R";
  }>;
  wholeDiff: string;         // unified diff, used for CL-wide rules
}
```

## LLM driver -- `@earendil-works/pi-coding-agent` SDK

No shelling out to the `pi` CLI. The tool imports `createAgentSession`
and `ModelRuntime` directly.

- `--model <provider/id>` e.g.
  `--model google/gemini-2.5-pro`,
  `--model anthropic/claude-sonnet-4-5`. Resolved with
  `ModelRuntime.create()` then `.getModel(provider, id)`. If omitted,
  pick the first model from `modelRuntime.getAvailable()`. Error with a
  helpful message listing available models when the requested one has
  no API key.
- `--thinking <off|low|medium|high>`.
- Context files, extensions, skills: disabled. The agent must see
  exactly the rule body plus the diff, nothing else, to be reproducible.

### Auth / credentials

Reuse the existing `pi` user config: `ModelRuntime.create()` with no
overrides reads from `~/.pi/` (and `$PI_CODING_AGENT_DIR` if set),
picking up stored OAuth sessions and `models.json` custom providers,
plus the standard provider env vars (`ANTHROPIC_API_KEY`,
`GEMINI_API_KEY`, `OPENAI_API_KEY`, ...). No separate credential
plumbing in this tool. `--list-models` prints exactly what
`modelRuntime.getAvailable()` returns, so the user can see what their
`pi` setup authorizes.

### Sub-agents, in parallel

Each `(file, rule)` pair (or each CL-wide rule) runs in its **own
`AgentSession`**. The default Node worker pool processes N in parallel
(`--jobs N`, default `min(8, availableRules)`).

Rationale, in one line: isolated context per check keeps the prompt
small, lets rules fail independently, and lets us stream progress.

Per-rule session lifecycle:

1. `createAgentSession({ model, thinkingLevel, tools: [], systemPrompt:
   <rule body> + <shared "KB auditor" preamble> })`
2. `session.prompt(<rendered file + hunk + "report findings as JSON"
   contract>)`
3. subscribe to `message_update` events for progress (optional
   `--verbose` only)
4. read final assistant text, parse the JSON block, record findings +
   `SessionStats` (tokens, cost)
5. `session.dispose()`

The prompt contract (strict JSON, nothing else):

```json
{
  "violations": [
    {
      "line": 123,                  // in newContent, 1-based; null for CL-wide
      "snippet": "...",             // optional short excerpt
      "why": "one sentence, cites the rule"
    }
  ]
}
```

Empty `violations` = clean. Non-JSON output is treated as a soft error
and shown with `--verbose`; it never falsely reports a violation.

## Output

Default (text, Gerrit-agent-like):

```
components/foo/bar.cc:142
  [should_fix] general/avoid-trivial-single-use-wrapper-functions
  Why: Trivial forwarding wrappers add indirection without abstraction;
       inline into the public method.
  Hint: `BarWrapper` in bar.cc forwards unchanged to `Bar::DoThing`.

--- usage ------------------------------------------------------------
model:   google/gemini-2.5-pro
rules:   37 run, 34 clean, 3 with findings, 0 errors
files:   12
tokens:  input 184,220  output 6,112  cache-read 48,900  total 239,232
cost:    $0.34
wall:    11.2s   (jobs=8)
```

`--json` prints a single JSON doc with the same info, suitable for
piping. One line per finding, usage as a sibling field.

Exit code: `1` if any finding has severity `must_fix`, else `0`.
`--strict` promotes `should_fix` to `must_fix` for exit purposes.

### Per-rule token accounting

Aggregate `SessionStats` across sub-agent sessions:

```ts
total.tokens.input      += stats.tokens.input
total.tokens.output     += stats.tokens.output
total.tokens.cacheRead  += stats.tokens.cacheRead
total.tokens.cacheWrite += stats.tokens.cacheWrite
total.cost              += stats.cost
```

With `--usage-per-rule` also print a per-rule breakdown (sorted by
cost descending) so expensive rules are visible.

## CLI surface

```
git cl-agent-kb [input] [filters] [model] [output]

input (pick one; default local vs upstream)
  --staged                       git diff --cached
  --worktree                     git diff
  --range <A..B>                 explicit git range
  --cl <num> [--from PS] [--to PS] [--host <gerrit-host>]

filters
  --src <chromium/src>           override KB source checkout
  --rule <glob>                  restrict to rule-ids matching glob
                                 (repeatable; e.g. 'general/avoid-*')
  --files <glob>                 restrict to matching files
  --max-files <N>                safety cap, default 200

model
  --model <provider/id>          e.g. google/gemini-2.5-pro
  --thinking <level>             off | low | medium | high
  --list-models                  print models that have credentials

output
  --json                         machine-readable
  --verbose                      stream sub-agent progress
  --usage-per-rule               detailed cost breakdown
  --strict                       should_fix counts for exit code
  --jobs <N>                     concurrency (default min(8, rules))
  --dry-run                      print the (file, rule) pairs that
                                 would run, do not call the model

gerrit-only
  --no-checkout                  skip local checkout; pull KB from
                                 gitiles and diff/content from Gerrit
                                 REST. Implied by --cl outside a
                                 chromium checkout.
  --kb-ref <ref-or-sha>          KB pin for --no-checkout
                                 (default refs/heads/main)
  --host <gerrit-host>           Gerrit host (default
                                 chromium-review.googlesource.com)
  --auth <mode>                  none | gitcookies | bearer

state / delta
  --resume / --no-resume         default: on. Skip (rule, file) pairs
                                 whose rule body + file content + model
                                 are unchanged since the last run.
  --no-retry-errors              treat prior errored entries as done
  --since <PS>                   diff this run against a prior CL
                                 patchset snapshot and label findings
                                 new | still-present | resolved |
                                 unchanged
  --strict-delta                 still-present findings fail the exit
  --state-dir <path>             override .git/cl-agent-kb/
```

## Install

```
npm i -g @hjanuschka/cl-agent-kb       # provides bin `git-cl-agent-kb`
```

Then `git cl-agent-kb ...` works -- git dispatches `git <foo>` to
`git-<foo>` on PATH.

## --no-checkout (Gerrit-only fast path)

For a low-friction check with nothing but a CL number -- no chromium
checkout, no clone, no `git fetch`. Everything comes from Gerrit REST
+ gitiles.

Trigger: `--no-checkout` (implied by `--cl ...` when run outside a
chromium checkout, unless `--src` is passed).

### Where the KB comes from

- Default: fetch `agents/knowledge_base/` from
  `https://chromium.googlesource.com/chromium/src/+/<ref>/agents/knowledge_base?format=TEXT`
  via gitiles, recursively. Pinned to `refs/heads/main` by default;
  `--kb-ref <ref-or-sha>` overrides (reproducibility).
- Cached under `~/.cache/cl-agent-kb/kb/<sha>/` so the next run is
  zero-network for the KB. Cache key = resolved commit sha of
  `agents/knowledge_base`.
- Falls back to `--src` if given.

### Where the diff comes from

`--cl 1234 [--from PS --to PS] --no-checkout`:

- `GET /changes/<id>?o=ALL_REVISIONS&o=CURRENT_REVISION` -> resolve PS
  numbers to revision shas, list changed files per PS.
- For each changed file in `--to`:
  - post-image content: `GET /changes/<id>/revisions/<to>/files/<path>/content`
    (base64-decoded).
  - unified diff: `GET /changes/<id>/revisions/<to>/files/<path>/diff?base=<fromPS>`
    (Gerrit's diff JSON), rendered to unified-diff text locally.
- No local git at all. `wholeDiff` is assembled from the per-file
  diffs; this is enough for CL-wide rules.

### Auth

- Public Gerrit: anonymous works.
- Google-internal Gerrit: reuse `~/.gitcookies` (Gerrit REST honors it
  on `*.googlesource.com` with the `/a/` prefix). `--host` lets the
  user point at a different Gerrit; `--auth none|gitcookies|bearer`
  picks the scheme.

### Limits of --no-checkout

- Content-pattern gating in `COMMON_METADATA` still works (we have
  file contents).
- Rules that need repo-wide context (OWNERS, DEPS, cross-file
  references) will be weaker without the full tree. For v0.2 these
  rules are allowed to say "insufficient context" in the JSON reply
  and are reported as `skipped (no-checkout)` rather than `clean`.
- State / resume / `--since` all work identically; the state file
  lives in `~/.cache/cl-agent-kb/state/cl-<num>.json` when there is no
  `.git` dir to host it.

### Example

```
# zero-setup check of a CL
git cl-agent-kb --cl 5678901 --no-checkout --model google/gemini-2.5-pro

# pin KB to a known-good commit for reproducibility
git cl-agent-kb --cl 5678901 --no-checkout --kb-ref <sha>

# re-check after PS3 lands, comparing to PS2
git cl-agent-kb --cl 5678901 --no-checkout --to 3 --since 2
```

## Resumability and delta re-runs

Every run writes an on-disk state file as sub-agent sessions complete.
An interrupted run (Ctrl+C, machine reboot, provider outage) can be
resumed; a later run against a new patchset only re-checks what
actually changed.

### State file

JSON, one file per run target, written to `.git/cl-agent-kb/`:

```jsonc
{
  "version": 1,
  "target": { "kind": "cl", "num": 1234, "from": "ps1", "to": "ps3" },
  // or     { "kind": "local", "base": "<sha>", "head": "<sha>" }
  "model":  "google/gemini-2.5-pro",
  "kb_src_sha": "<git sha of agents/knowledge_base at run start>",
  "started_at": "...",
  "finished_at": "..." | null,
  "entries": {
    // key = sha256(rule_id + "\0" + file_path)  (CL-wide: file_path="")
    "<key>": {
      "rule_id":    "general/avoid-trivial-...",
      "rule_sha":   "<sha256 of rule .md body>",
      "file":       "components/foo/bar.cc",
      "file_sha":   "<sha256 of post-image content>",
      "status":     "done" | "error" | "skipped",
      "findings":   [ { line, snippet, why, severity } ],
      "stats":      { input, output, cacheRead, cacheWrite, cost }
    }
  }
}
```

### Resume (`--resume`, default on)

Before scheduling a `(rule, file)` pair, look it up in the state file by
key. Skip if:

- `status == "done"`, and
- stored `rule_sha` matches the current rule body, and
- stored `file_sha` matches the current file post-image, and
- stored model id matches the requested model.

Failed entries (`status == "error"`) are re-run unless `--no-retry-errors`.
The final report merges resumed entries and freshly run ones; the
`usage` block reports *only* what this run actually spent, plus a
`cached:` line showing what was skipped.

`--no-resume` forces a clean run and overwrites the state file.

### Delta vs a prior patchset (`--since PS<N>`)

For `--cl 1234 --to ps3 --since ps2`:

1. Load `cl-1234-ps2.json` as the "before" state. Error if missing.
2. Compute current `(rule, file)` set from the `ps3` tree, keyed as
   above.
3. Compare per key:
   - `file_sha` and `rule_sha` both unchanged -> **carry**. Finding
     status in output = `unchanged`. No model call.
   - Changed, and the old entry had findings, and the new run returns
     none -> status = `resolved` (highlighted, this is the whole
     point).
   - Changed, old had none, new has some -> status = `new`.
   - Changed, both have findings -> status = `still-present` (diffed
     by line/why to catch "same bug, same place").
   - Only exists in new (file added at ps3) -> `new`.
   - Only exists in old (file removed) -> dropped from report unless
     `--include-resolved-removed`.

At run end, snapshot the fresh state to `cl-1234-ps3.json` so a later
`--since ps3` works.

### Delta exit code

- Default exit code rules (must_fix -> 1) still apply, but only on
  *new* and *still-present* findings. `resolved` and `unchanged-clean`
  don't fail the run. `--strict-delta` additionally fails on
  `still-present`.

### Report additions

Text mode prints a short delta summary when `--since` is used:

```
--- delta vs ps2 -----------------------------------------------------
new:            2
still-present:  1
resolved:       4   <-- these were flagged in ps2 and are gone in ps3
unchanged:     29
```

Findings are grouped by status, resolved first (green), then
still-present (yellow), then new (red).

## State / cache layout

```
<repo>/.git/cl-agent-kb/
  local-<branch>.json         # current local run state
  cl-<num>.json               # current CL run state
  cl-<num>-ps<N>.json         # archived per-patchset snapshots for --since
```

Archived snapshots are copies of the live state file taken at the end
of a successful run, named by `--to`. `--since PS2` reads
`cl-<num>-ps2.json`.

## Layout

```
cl-agent-kb/
  package.json              # bin: { "git-cl-agent-kb": "dist/cli.js" }
  src/
    cli.ts                  # arg parsing, orchestration
    kb/
      load.ts               # walk rules dir, parse front matter
      metadata.ts           # COMMON_METADATA text-proto reader
      match.ts              # (file, rule) selection
    diff/
      local.ts              # git diff modes
      gerrit.ts             # --cl, --from, --to
      parse.ts              # unified-diff -> hunks
    run/
      session.ts            # one sub-agent run, returns {findings, stats}
      pool.ts               # bounded concurrency
    report/
      text.ts
      json.ts
      usage.ts
  test/
    fixtures/               # tiny fake KB + fake diff for unit tests
  SPEC.md
  README.md
```

## v0.1 scope (prove the loop)

1. Load one rule family from a real KB path
   (`general/cpp_design_and_testing/` + metadata).
2. Local diff only, `--worktree`.
3. One rule: `avoid-trivial-single-use-wrapper-functions`.
4. Single-process, no parallelism (`--jobs 1`).
5. Text output + total usage block.
6. State file written and re-read, so `--resume` works on an
   interrupted run (same rule/file/model skipped).
7. Fixture: a toy `foo.cc` that obviously triggers the rule, check we
   detect it; a toy `bar.cc` that doesn't, check we don't.

## v0.2 scope

- Full KB load, including `COMMON_METADATA` content-pattern gating.
- `--cl` mode with `--from/--to`.
- `--since <PS>` delta runs (new | still-present | resolved | unchanged).
- `--jobs` concurrency with streaming progress.
- `--json`, `--usage-per-rule`, `--strict`, `--strict-delta`.
- CL-wide rules.

## Open items

- CL-wide rule prompt: diff only, or diff + top-N file bodies? Start
  with diff only; revisit if false-negative rate is bad.
- Rule globbing syntax: minimatch over the rule `name`. Confirmed
  minimatch is already a transitive dep via pi-coding-agent.
- Cache: v0.2 could key `(rule-id, file sha, rule file sha, model id)`
  on disk to skip re-checks when iterating. Out of scope for v0.1.
