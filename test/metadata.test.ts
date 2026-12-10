import { test } from "node:test";
import { strict as assert } from "node:assert";
import { parseMetadata } from "../src/kb/metadata.ts";

test("parses path_expression + content_patterns + rules", () => {
  const src = `agentic_review {
    capability_groups {
      path_expression: "(?:.*/)?[^/]*\\\\.(?:h|cc)"
      content_patterns: "\\\\bHeapArray\\\\b"
      rules: "agents/knowledge_base/rules/a.md"
      rules: "agents/knowledge_base/rules/b.md"
    }
    capability_groups {
      rules: "agents/knowledge_base/rules/cl-wide.md"
    }
  }`;
  const m = parseMetadata(src);
  assert.equal(m.groups.length, 2);
  assert.equal(m.groups[0].pathExpression, "(?:.*/)?[^/]*\\.(?:h|cc)");
  assert.deepEqual(m.groups[0].contentPatterns, ["\\bHeapArray\\b"]);
  assert.equal(m.groups[0].rules.length, 2);
  assert.equal(m.groups[1].pathExpression, undefined);
  assert.equal(m.groups[1].rules[0], "agents/knowledge_base/rules/cl-wide.md");
});

test("handles comments and whitespace", () => {
  const src = `# header
agentic_review {
  # a group
  capability_groups { rules: "x.md" }
}`;
  const m = parseMetadata(src);
  assert.equal(m.groups.length, 1);
  assert.equal(m.groups[0].rules[0], "x.md");
});
