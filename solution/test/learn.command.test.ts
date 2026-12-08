import { test } from "node:test";
import assert from "node:assert/strict";
import { distinguish, isHowTo, isLookup, isTransient, isTypo, parseCommand } from "../src/learn/command.ts";
import { keyLine, signature } from "../src/learn/failure.ts";
import { deriveTopics } from "../src/recall/topics.ts";

test("parseCommand: program, family and regex for ~30 commands", () => {
  const table: [string, string, string][] = [
    // command, program, family
    ["npm test", "npm test", "js"],
    ["npm run test:unit", "npm run test:unit", "js"],
    ["npm run build -- --watch", "npm run build", "js"],
    ["pnpm install", "pnpm install", "js"],
    ["yarn test", "yarn test", "js"],
    ["bun run dev", "bun run dev", "js"],
    ["npx vitest run", "vitest run", "js"],
    ["pnpm exec jest src", "jest src", "js"],
    ["bunx tsx script.ts", "tsx", "js"],
    ["node server.js", "node", "js"],
    ["CI=1 npm test", "npm test", "js"],
    ["FOO=1 BAR=2 make build", "make build", "make"],
    ["cd web && npm test", "npm test", "js"],
    ["cd web; cd .. && pytest -x", "pytest", "py"],
    ["sudo apt install foo", "apt install", "apt"],
    ["time cargo test", "cargo test", "rust"],
    ["env FOO=1 go build ./...", "go build", "go"],
    ["python -m pytest tests", "python -m pytest", "py"],
    ["python3 manage.py migrate", "python3", "py"],
    ["pip install -r requirements.txt", "pip install", "py"],
    ["./node_modules/.bin/jest", "jest", "js"],
    ["./gradlew test", "gradlew test", "jvm"],
    ["mvn -q package", "mvn", "jvm"],
    ["docker compose up", "docker compose", "docker"],
    ["docker-compose up -d", "docker-compose up", "docker"],
    ["bundle exec rspec", "bundle exec", "ruby"],
    ["composer install", "composer install", "php"],
    ["dotnet test", "dotnet test", "dotnet"],
    ["git status | head", "git status", "git"],
    ["just build", "just build", "make"],
  ];
  assert.equal(table.length, 30);
  for (const [cmd, program, family] of table) {
    const p = parseCommand(cmd)!;
    assert.equal(p.program, program, cmd);
    assert.equal(p.family, family, cmd);
    assert.match(cmd, new RegExp(p.regex!), `its own regex matches ${cmd}`);
  }
  assert.equal(parseCommand("   "), undefined);
  assert.equal(parseCommand("FOO=1"), undefined);
});

test("suggested regex starts at the command and does not match other programs", () => {
  const re = (cmd: string) => new RegExp(parseCommand(cmd)!.regex!);
  assert.ok(re("npm test").test("cd app && CI=1 npm test -- --watch"));
  assert.ok(!re("npm test").test("echo npm test"), "not mid-line");
  assert.ok(!re("npm test").test("npm run test:unit"));
  assert.ok(!re("npm test").test("pnpm test"));
  assert.ok(!re("npm run test").test("npm run test:unit"));
  assert.ok(re("python -m pytest").test("python -m pytest -x"));
  assert.ok(!re("pytest").test("python -m pytest"));
  assert.ok(!re("tsc --noEmit").test("npx tsc --noEmit"));
  assert.ok(re("npx tsc").test("npx tsc -b"));
  assert.ok(re("make build").test("DATABASE_URL=x make build"));
  assert.ok(re("./gradlew test").test("./gradlew test"));
});

test("parseCommand: quotes, sudo flags, scripts, chains, pipes", () => {
  assert.equal(parseCommand("FOO='a b' npm test")!.program, "npm test");
  assert.equal(parseCommand("sudo -u app npm test")!.program, "npm test");
  assert.equal(parseCommand("echo 'a && b' && npm test")!.program, "npm test");
  assert.equal(parseCommand("npm run lint")!.program, "npm run lint");
  assert.notEqual(parseCommand("npm run lint")!.program, parseCommand("npm run build")!.program);
  assert.equal(parseCommand("pnpm run test:unit -- -x")!.script, "test:unit");
  assert.equal(parseCommand("npm test")!.script, undefined);
  assert.equal(parseCommand("npm test 2>&1 | tail -40")!.filtered, true);
  assert.equal(parseCommand("npm test | tee out.log")!.filtered, true);
  assert.equal(parseCommand("npm test")!.filtered, false);
  // A chain: the regex is about the part the error names, or there is none.
  const chain = "npm install && npm run build && npm test";
  assert.equal(parseCommand(chain, "npm ERR! code ERESOLVE")!.regex, undefined);
  assert.match("npm test", new RegExp(parseCommand(chain, "npm ERR! Test failed in npm test")!.regex!));
  assert.equal(parseCommand(chain, "npm ERR! Test failed in npm test")!.program, "npm test");
});

test("distinguish: the regex must not match the working command", () => {
  const re = parseCommand("make")!.regex!;
  const out = distinguish(re, "make -C sub")!;
  assert.ok(new RegExp(re).test("make -C sub") && !new RegExp(out).test("make -C sub"));
  assert.ok(new RegExp(out).test("make build"));
  assert.equal(distinguish(re, "cd sub && make"), undefined);
  assert.equal(distinguish(parseCommand("make build")!.regex!, "DATABASE_URL=x make build"), undefined);
  const re2 = parseCommand("pytest")!.regex!;
  assert.equal(distinguish(re2, "python -m pytest"), re2, "no overlap: unchanged");
});

test("how-to errors, lookups", () => {
  for (const e of ["bash: tsc: command not found", "npm ERR! Missing script: \"test\"", "No module named 'app'", "DATABASE_URL is not set", "make: *** No rule to make target 'x'", "Error: no test specified"])
    assert.ok(isHowTo(e), e);
  for (const e of ["FAIL src/a.test.ts", "assert 1 == 2", "error: failed to push some refs", "test result: FAILED. 1 passed; 1 failed"]) assert.ok(!isHowTo(e), e);
  assert.ok(isLookup(parseCommand("node -v")!, "node -v"));
  assert.ok(isLookup(parseCommand("ls x")!, "ls x"));
  assert.ok(!isLookup(parseCommand("npm test")!, "npm test"));
});

test("typos and transient errors", () => {
  assert.ok(isTypo("gti", "git"));
  assert.ok(isTypo("ngm", "npm"));
  assert.ok(!isTypo("npm", "pnpm"), "two known tools are alternatives, not a typo");
  assert.ok(!isTypo("pytest", "python"));
  assert.ok(!isTypo("make", "make"));
  for (const e of ["npm ERR! code ETIMEDOUT", "read ECONNRESET", "getaddrinfo EAI_AGAIN registry", "socket hang up", "GET /x 503 Service Unavailable", "API rate limit exceeded", "HTTP 429"])
    assert.ok(isTransient(e), e);
  for (const e of ["Error: no test specified", "bind: address already in use :5432", "ModuleNotFoundError: pytest"]) assert.ok(!isTransient(e), e);
});

test("key line and signature", () => {
  assert.equal(keyLine("> app@1.0.0 test\n> echo\n\nError: no test specified\nmore"), "Error: no test specified");
  assert.equal(keyLine('Exit code 1\n\n> app@1.0.0 test\n> echo "Error: no test specified" && exit 1\n\nError: no test specified'), "Error: no test specified");
  assert.equal(keyLine("Error: Exit code 1\nError: nope"), "Error: nope");
  assert.equal(keyLine(" ✓ a (3)\n ❯ b (2)\n FAIL  src/b.test.ts > x\nAssertionError: expected 2 to be 3"), "AssertionError: expected 2 to be 3");
  assert.equal(keyLine("=== FAILURES ===\nfailed one\nTypeError: x is not a function"), "TypeError: x is not a function", "an Error line beats a merely failing-sounding one");
  assert.equal(keyLine("Exit code 1\n"), "");
  assert.equal(keyLine("starting\nall done\nbye"), "bye");
  assert.equal(keyLine("x".repeat(500)).length, 300);
  const a = signature("npm test", 'Error: ENOENT /home/a/x.js line 12 "foo" at 2026-01-01T10:00:00Z');
  const b = signature("npm test", 'Error: ENOENT /tmp/zzz/y.js line 99 "bar" at 2027-05-05T11:11:11Z');
  assert.equal(a, b, "numbers, paths, quotes and timestamps do not change it");
  assert.notEqual(a, signature("npm test", "Error: something else"));
  assert.notEqual(signature("npm run lint", "Error: 3 problems"), signature("npm run build", "Error: 3 problems"), "the script is part of it");
  assert.notEqual(a, signature("npm run", 'Error: ENOENT /home/a/x.js line 12 "foo" at 2026-01-01T10:00:00Z'));
});

test("derived topics skip the generic words of a failure", () => {
  assert.deepEqual(deriveTopics("Run `npm run test:unit`; `npm test` failed with an error"), ["unit"]);
});

test("demo sweep: in a compound command, cd is never the failing program, and names match as whole words", () => {
  const c = `cd "." && ls -a && cat package.json; grep -rn "x" . | head`;
  const p = parseCommand(c, 'abcdef "error": "gen: no target configured (pass --target=web)" tools/x')!;
  assert.notEqual(p.base, "cd");
  assert.ok(isLookup(p, c), "a grep/ls/cat listing is a lookup, not a failure");
  assert.equal(parseCommand(`cd web && npm test`, "npm test failed")!.base, "npm");
});
