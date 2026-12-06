// The hackathon ./check flags any file matching its secret regex. Run that same regex over everything the
// plugin writes in a busy scenario, fed with fake secrets in every field.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { mutate } from "../src/store/store.ts";
import { audit } from "../src/util/log.ts";
import { allBytes, rule, tempProject } from "./helpers/project.ts";
import { fakeSecrets, secretForms } from "./helpers/fake-secrets.ts";

function checkRegex(): RegExp {
  const src = readFileSync(join(import.meta.dirname, "..", "..", "check"), "utf8");
  const m = /grep -IlE \\\n\s+'([^']+)'/.exec(src);
  assert.ok(m, "found the secret regex in ./check");
  // POSIX classes used by ./check -> JS
  return new RegExp(m[1]!.replace(/\[:space:\]/g, "\\s"));
}

test("nothing the plugin writes trips ./check's secret scan", () => {
  const re = checkRegex();
  const root = tempProject();
  const secrets = [...fakeSecrets().map((s) => s.value), ...secretForms().map((f) => f.form)];
  mutate(root, (rules) => ({
    rules: [
      ...rules,
      ...secrets.map((s, i) =>
        rule({ id: `r_s${i}`, text: `remember this about deploys: ${s}`, why: `because ${s}`, scope: { commands: [s], topics: [s] } }),
      ),
    ],
    value: null,
  }));
  for (const s of secrets) audit(root, { event: "test", note: s });
  const bytes = allBytes(join(root, ".claude"));
  assert.ok(bytes.length > 1000);
  assert.equal(re.test(bytes), false, "a secret shape survived into .claude/memory");
});
