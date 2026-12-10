<h1 align="center">git cl-agent-kb</h1>

<p align="center">
  <strong>Pre-flight the Chromium Code Review Agent on your own CL -- before Gerrit does.</strong>
</p>

<p align="center">
  <a href="https://github.com/hjanuschka/cl-kb/blob/main/LICENSE"><img alt="MIT" src="https://img.shields.io/badge/license-MIT-black.svg?style=flat-square"></a>
  <img alt="Node" src="https://img.shields.io/badge/node-%E2%89%A520-black.svg?style=flat-square">
  <img alt="SDK" src="https://img.shields.io/badge/built%20with-%40earendil--works%2Fpi--coding--agent-ff2d87?style=flat-square">
  <a href="https://asciinema.org/a/xPtcq6KkMt7QhlZm"><img alt="asciinema" src="https://img.shields.io/badge/demo-asciinema-5eead4?style=flat-square"></a>
</p>

<p align="center">
  <img src="docs/demo-cl.gif" alt="auditing a Gerrit CL in seconds" width="100%">
</p>

<p align="center">
  <sub><strong>Above:</strong> auditing a live Gerrit CL from an empty terminal in seconds with Gemini. <sub>No checkout. No clone. No setup.</sub></sub>
</p>

---

## Why

The Chromium Code Review Agent comments on CLs *after* you upload. By then your reviewer has already pinged you, CI has already run, and your `Change-Id` is etched in reviewers' inboxes.

`git cl-agent-kb` runs the same knowledge base **locally**, on the same diff, from the same terminal where you wrote it. Fix the warnings before anyone sees them.

## Install

```sh
npm install -g @hjanuschka/cl-agent-kb
```

Git automatically wires up the `git cl-agent-kb` subcommand.

## 60-second tour

```sh
# a public Gerrit CL, right now, nothing checked out
git cl-agent-kb --cl 8735821 --no-checkout

# the current branch, before upload
git cl-agent-kb

# only one rule, 1 job, max speed for a tight loop
git cl-agent-kb --rule 'styleguide/cpp/headers/include-what-you-use' --jobs 1
```

Output: a banner with your target, findings grouped by severity, a summary table, and a usage table with real token counts and dollars spent.

## Delta mode -- prove your fix landed

<p align="center">
  <img src="docs/demo-delta.gif" alt="delta mode" width="100%">
</p>

After you push a new patchset, re-run with `--since ps<N>` and every finding is labeled:

| badge | meaning |
|-------|---------|
| `new` | appeared in this patchset |
| `still-present` | was flagged before, is still flagged |
| `resolved` | **was flagged before, gone now** |
| `unchanged` | file + rule didn't move |

```sh
# capture a baseline at PS5
git cl-agent-kb --cl 8735821 --to 5 --no-checkout

# after you push PS7:
git cl-agent-kb --cl 8735821 --to 7 --since ps5 --no-checkout
```

`resolved` is the whole reason this tool exists.

## What makes it fast

- **One sub-agent per `(rule, file)` pair.** Isolated context, parallel by default, cost accounted per check.
- **Resumable.** State keyed by `sha256(rule) + sha256(file) + model`. Re-run is free for anything you didn't change.
- **No checkout required.** `--no-checkout` pulls the rule bodies via gitiles, the diff and files via the Gerrit REST API. First run caches to `~/.cache/cl-agent-kb/`; next run is zero-network for the KB.
- **Reuses your `pi` auth.** Whatever `~/.pi/` says is yours, this tool can use. `--list-models` shows exactly what's wired up.

## Model support

Any provider the [`@earendil-works/pi-coding-agent`](https://www.npmjs.com/package/@earendil-works/pi-coding-agent) SDK supports:

```sh
git cl-agent-kb --model google-ai-ultra/gemini-4-hydrogen ...
git cl-agent-kb --model anthropic/claude-sonnet-5 ...
git cl-agent-kb --model openai-codex/gpt-6-sol ...
git cl-agent-kb --list-models
```

## Integrating into another agent

```sh
git cl-agent-kb --cl 8735821 --no-checkout --json > findings.json
```

...emits a strict JSON doc with `findings[]`, `delta`, `usage`, `perRule`. The schema and a dense agent-oriented guide are printed by:

```sh
git cl-agent-kb --ai
```

140 lines of recipes, invariants, exit codes, and gotchas. Paste it into a system prompt.

## CLI at a glance

```
Input (default: local vs @{upstream}):
  --staged                       git diff --cached
  --worktree                     git diff
  --range A..B                   explicit range
  --cl N [--from PS] [--to PS]   a Gerrit CL
  --no-checkout                  no local repo, KB via gitiles + diff via REST

Model:
  --model provider/id            e.g. google-ai-ultra/gemini-4-hydrogen
  --thinking <off|low|medium|high>
  --list-models

Filters:
  --rule <glob>                  repeat; e.g. 'styleguide/cpp/*'
  --files <glob>                 repeat
  --max-files N                  safety cap

State / delta:
  --resume / --no-resume         skip unchanged pairs (default on)
  --since PS<N>                  compare to a snapshot and classify findings

Output:
  --json                         machine-readable, strict schema
  --usage-per-rule               per-rule cost breakdown
  --strict                       should_fix fails the exit code
  --strict-delta                 still-present findings fail the exit code
  --jobs N                       concurrency
  --dry-run                      list (rule, file) pairs, no model calls
  --ai                           detailed guide for downstream agents
```

## How it works

```
                     (rule, file) pairs
   knowledge base  ─────────────────────►  bounded worker pool
      │                                      │
      │                                      │   one isolated AgentSession
   COMMON_METADATA                           │   per pair, strict JSON reply
      │                                      ▼
   Gerrit CL  ──►  diff + file content  ──►  state file  ──►  report
                                              │
                                              └──  resume + --since delta
```

Everything is TypeScript, Node 20+, zero native deps.

## Status

Early days, built in one afternoon, running happily against live chromium-review.googlesource.com CLs. Issues and PRs welcome.

## License

MIT &copy; hjanuschka
