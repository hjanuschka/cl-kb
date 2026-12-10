import { test } from "node:test";
import { strict as assert } from "node:assert";
import { parseUnifiedDiff } from "../src/diff/parse.ts";

test("parses a modified file with one hunk", () => {
  const diff = `diff --git a/foo.cc b/foo.cc
index 1111111..2222222 100644
--- a/foo.cc
+++ b/foo.cc
@@ -1,3 +1,4 @@
 line a
-line b
+line B
+line C
 line d
`;
  const files = parseUnifiedDiff(diff);
  assert.equal(files.length, 1);
  assert.equal(files[0].path, "foo.cc");
  assert.equal(files[0].status, "M");
  assert.equal(files[0].hunks.length, 1);
  assert.equal(files[0].hunks[0].newStart, 1);
  assert.equal(files[0].hunks[0].newLines, 4);
});

test("detects added files", () => {
  const diff = `diff --git a/new.cc b/new.cc
new file mode 100644
index 0000000..1111111
--- /dev/null
+++ b/new.cc
@@ -0,0 +1,1 @@
+hello
`;
  const files = parseUnifiedDiff(diff);
  assert.equal(files[0].status, "A");
});
