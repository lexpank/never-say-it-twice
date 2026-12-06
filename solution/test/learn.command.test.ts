import { test } from "node:test";
import assert from "node:assert/strict";
import { isTransient, isTypo, parseCommand } from "../src/learn/command.ts";
import { keyLine, signature } from "../src/learn/failure.ts";

test("parseCommand: program, family and regex for ~30 commands", () => {
  const table: [string, string, string][] = [
    // command, program, family
    ["npm test", "npm test", "js"],
    ["npm run test:unit", "npm run", "js"],
    ["npm run build -- --watch", "npm run", "js"],
    ["pnpm install", "pnpm install", "js"],
    ["yarn test", "yarn test", "js"],
    ["bun run dev", "bun run", "js"],
    ["npx vitest run", "vitest", "js"],
    ["pnpm exec jest src", "jest", "js"],
    ["bunx tsx script.ts", "tsx", "js"],
    ["node server.js", "node", "js"],
    ["CI=1 npm test", "npm test", "js"],
    ["FOO=1 BAR=2 make build", "make", "make"],
    ["cd web && npm test", "npm test", "js"],
    ["cd web; cd .. && pytest -x", "pytest", "py"],
    ["sudo apt install foo", "apt", "apt"],
    ["time cargo test", "cargo", "rust"],
    ["env FOO=1 go build ./...", "go", "go"],
    ["python -m pytest tests", "python", "py"],
    ["python3 manage.py migrate", "python3", "py"],
    ["pip install -r requirements.txt", "pip", "py"],
    ["./node_modules/.bin/jest", "jest", "js"],
    ["./gradlew test", "gradlew", "jvm"],
    ["mvn -q package", "mvn", "jvm"],
    ["docker compose up", "docker", "docker"],
    ["docker-compose up -d", "docker-compose", "docker"],
    ["bundle exec rspec", "bundle", "ruby"],
    ["composer install", "composer", "php"],
    ["dotnet test", "dotnet", "dotnet"],
    ["git status | head", "git", "git"],
    ["just build", "just", "make"],
  ];
  assert.equal(table.length, 30);
  for (const [cmd, program, family] of table) {
    const p = parseCommand(cmd)!;
    assert.equal(p.program, program, cmd);
    assert.equal(p.family, family, cmd);
    assert.match(cmd, new RegExp(p.regex), `its own regex matches ${cmd}`);
  }
  assert.equal(parseCommand("   "), undefined);
  assert.equal(parseCommand("FOO=1"), undefined);
});

test("suggested regex matches the failing command and not the working one", () => {
  const re = (cmd: string) => new RegExp(parseCommand(cmd)!.regex);
  assert.ok(re("npm test").test("npm test"));
  assert.ok(re("npm test").test("cd app && CI=1 npm test -- --watch"));
  assert.ok(!re("npm test").test("npm run test:unit"));
  assert.ok(!re("npm test").test("pnpm test"));
  assert.ok(re("npm run test").test("npm run test"));
  assert.ok(!re("npm run test").test("npm run test:unit"));
  assert.ok(re("python -m pytest").test("python -m pytest -x"));
  assert.ok(!re("python -m pytest").test("python -m unittest"));
  assert.ok(re("make build").test("DATABASE_URL=x make build"));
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
  assert.equal(keyLine("starting\nall done\nbye"), "bye");
  assert.equal(keyLine("x".repeat(500)).length, 300);
  const a = signature("npm test", 'Error: ENOENT /home/a/x.js line 12 "foo" at 2026-01-01T10:00:00Z');
  const b = signature("npm test", 'Error: ENOENT /tmp/zzz/y.js line 99 "bar" at 2027-05-05T11:11:11Z');
  assert.equal(a, b, "numbers, paths, quotes and timestamps do not change it");
  assert.notEqual(a, signature("npm test", "Error: something else"));
  assert.notEqual(a, signature("npm run", 'Error: ENOENT /home/a/x.js line 12 "foo" at 2026-01-01T10:00:00Z'));
});
