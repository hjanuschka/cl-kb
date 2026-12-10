# git cl-agent-kb

<p align="center">
  <img src="docs/demo-cl.gif" alt="audit a Gerrit CL from the terminal" width="100%">
</p>

<p align="center">
  <sub>Live asciinema: <a href="https://asciinema.org/a/xPtcq6KkMt7QhlZm">pre-flight audit</a> &middot; <a href="https://asciinema.org/a/8EBzq32E8yztP1Qc">delta vs prior patchset</a></sub>
</p>

Run the public Chromium Code Review Agent knowledge base against a diff
or a Gerrit CL, locally, before upload. Surfaces the same
"Please fix this WARNING reported by Chromium Code Review Agent: ..."
findings the bot posts on Gerrit, so they can be fixed in-place instead
of in a follow-up patchset.

Source of truth for the rules:
`chromium/src/agents/knowledge_base/rules/` (public subset only).

Status: v0.1 working. See [SPEC.md](./SPEC.md) for the full design.

What's in:

- loads the public KB (`agents/knowledge_base/rules/**` + `COMMON_METADATA`)
- `git diff` modes (upstream, staged, worktree, range)
- Gerrit CL mode `--cl N [--from PS --to PS]` via REST
- `--no-checkout`: no chromium clone needed, KB pulled from gitiles,
  diff/content from Gerrit, cached under `~/.cache/cl-agent-kb/`
- `@earendil-works/pi-coding-agent` SDK as the LLM driver; one isolated
  sub-agent `AgentSession` per `(rule, file)` with bounded `--jobs`
- reuses `~/.pi/` auth; `--model provider/id`, `--list-models`
- resumable state in `.git/cl-agent-kb/`, `--since PS<N>` diffs findings
  as `new | still-present | resolved | unchanged`
- fancy TTY: braille spinner, live progress bar, boxed tables, 256-color
- token + cost totals, `--usage-per-rule`

## Delta mode

Run it again after you push a new patchset; `--since ps<N>` labels each
finding `new | still-present | resolved | unchanged`, so a fix is
proven numerically instead of eyeballed:

<p align="center">
  <img src="docs/demo-delta.gif" alt="delta mode: resolved vs still-present vs new" width="100%">
</p>

## Quick shape

```sh
# local, uncommitted + committed vs upstream
git cl-agent-kb

# staged only
git cl-agent-kb --staged

# a Gerrit CL, latest patchset vs its parent
git cl-agent-kb --cl 1234

# a Gerrit CL, compare two patchsets
git cl-agent-kb --cl 1234 --from 1 --to 3

# restrict to one rule (dev)
git cl-agent-kb --rule 'general/avoid-trivial-*'
```
