# git cl-agent-kb

Run the public Chromium Code Review Agent knowledge base against a diff
or a Gerrit CL, locally, before upload. Surfaces the same
"Please fix this WARNING reported by Chromium Code Review Agent: ..."
findings the bot posts on Gerrit, so they can be fixed in-place instead
of in a follow-up patchset.

Source of truth for the rules:
`chromium/src/agents/knowledge_base/rules/` (public subset only).

Status: design. See [SPEC.md](./SPEC.md).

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
