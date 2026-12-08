# never-say-it-twice

A Claude Code plugin that gives a project a memory. It keeps what you agree in passing, with who said it, when and why, and brings each rule back only where it applies: the folder, the command, the moment. It ends rules when their condition is met, flags ones that went stale, learns from failed commands, replaces outdated `CLAUDE.md` lines instead of adding contradictions, and blocks an action once a written rule has been broken twice. Everything is plain JSON in the project, no model calls and no network.

## The six jobs

| Job | What the plugin does | What you see |
|---|---|---|
| Remember what was agreed, and why | Decision phrases in your prompt nudge Claude to call `remember`; rules are saved with who/when/why in `.claude/memory/rules.json` and a short briefing opens each session. | ``📌 remembered: Use pnpm, not npm · commands `npm` `` after a save; the briefing at session start. |
| Know when a rule stops applying | Rules can end on a date, when a branch is merged (squash and rebase merges included), or when a file is gone. Rules with `anchors` (e.g. `package.json#scripts.test:unit`) go stale when the anchor disappears. A sweep runs at session start and after tool calls. | `⌛ expired: <rule> (branch merged)`; `⚠ 2 rules may be stale: …`. Stale and expired rules are no longer briefed. |
| Apply a rule only where it belongs | Each rule has a scope: `paths` globs, `tools`, `commands` regexes, `topics`. A PreToolUse hook surfaces it when Claude touches a matching file or runs a matching command, and the prompt hook when you mention its topic. Unscoped rules go in the briefing. | The rule text appears as context only at that moment; elsewhere nothing. |
| Learn from what went wrong | When a Bash command fails and a similar one then works, the hook hands Claude the pair. Claude judges it and saves a `lesson` (`who: failure`) naming the command that works. | A lesson rule such as "`npm test` fails here; use `npm run test:unit`", shown before that command runs next time. |
| Keep the instructions clean | When a new rule overlaps a `CLAUDE.md` line or an older rule, the `remember` reply names it. Claude edits that line through its own `Edit` (you approve it), or retires the old rule. `/tidy` lists duplicates, contradictions, stale paths and temporary lines. | `CLAUDE.md:12 "use npm" may contradict the new rule r_ab12cd34. Check with the user, then replace that line (Edit).` |
| Stop a rule being broken again | Counts each time Claude does what a rule forbids after the rule was shown; the second break turns the rule into a block. `CLAUDE.md` lines are enforced the same way, with no `remember` call (see "What counts as a break"). | `⚠ broke a rule: use pnpm, not npm (1×)`, then `⛔ now blocking: use pnpm, not npm (broken 2×)`. A blocked call is denied with: `Blocked by a project rule (broken 2× before): use pnpm, not npm. why: … (user, 2026-12-06). If the user explicitly wants this anyway, ask them, then call allow_once with rule_id …` |

## Install

```
/plugin marketplace add lexpank/never-say-it-twice
/plugin install never-say-it-twice@never-say-it-twice
```

Or, in the brief's form:

```
/plugin install never-say-it-twice --marketplace lexpank/never-say-it-twice
```

The form is `plugin@marketplace`: both are named `never-say-it-twice` (`.claude-plugin/marketplace.json`, with `source: ./solution`).

Try it locally, with no install:

```
claude --plugin-dir /path/to/solution
```

Requirements:
- Claude Code 2.1.139 or newer. From the official changelog: hook `args` (exec form) arrived in 2.1.139, `userConfig` in 2.1.83, `${CLAUDE_PLUGIN_DATA}` in 2.1.78, and `permissionDecision` (including `"ask"`) in 1.0.59; `PostToolUseFailure` already exists in 2.1.119 (its first release is not named in the changelog). Only 2.1.339 was actually tested; versions in between are untested.
- Node 20 or newer. `solution/scripts/run.sh` looks, in order, at `$NSIT_NODE`, a cached earlier find, `node` on `PATH`, `~/.nvm`, volta, fnm, asdf, mise, `/opt/homebrew/bin`, `/usr/local/bin`, `/usr/bin`. Hooks often run without your shell `PATH`, hence the search. With no node, hooks exit quietly and the MCP server says so on stderr.
- git is optional; it is needed only for branch-merge expiry.
- Nothing to build: `solution/dist/nsit.mjs` is committed.

## How it works

One bundled entry point, `dist/nsit.mjs`, run as `nsit hook <event>` or `nsit mcp`. Hooks always exit 0, so a bug in the plugin cannot break a session.

| Hook | What it does |
|---|---|
| `SessionStart` | Runs the lifecycle sweep, then briefs the project-wide rules (max 12) and counts the scoped ones; prints `⌛ expired` and `⚠ may be stale` lines. |
| `UserPromptSubmit` | Detects decision/correction phrases and nudges Claude to save; surfaces rules whose topics match the prompt. |
| `PreToolUse` | Auto-approves the plugin's own tools (setting below), except `allow_once`, `forget` and `update_rule`, which always open Claude Code's permission prompt with a plain description of what will happen (headless `-p` runs cannot approve them); surfaces rules scoped to the file, folder (`Glob`/`Grep`, recall only) or Bash command; repeats the reminder for rules already broken; denies actions matching a blocking rule; denies Claude's own Edit/Write and Bash writes into `.claude/memory/` and the plugin's session state (people edit these by hand; Claude goes through the memory tools). |
| `PostToolUse` | Counts violations after the call ran, re-sweeps, confirms memory writes (`📌`), notes failure/success pairs, and checks `CLAUDE.md` edits against rules. |
| `PostToolUseFailure` | Bash only: records the failed command (scrubbed) for lesson learning and violation counting. |
| `Stop` | If a correction-like message saved nothing, asks Claude once to check. Silent otherwise. |

MCP server `memory` (tools are namespaced `mcp__plugin_never-say-it-twice_memory__*`):

| Tool | Purpose |
|---|---|
| `remember` | Save a rule (text, why, scope, expiry, anchors, enforce, replaces); reports conflicts and duplicates. |
| `update_rule` | Change text, scope, expiry, anchors or status (`active`, `retired`); `confirm` keeps a learned rule; `backed_by` records the check that enforces it. The only way to lower an enforced rule to `remind`. |
| `forget` | Remove a rule by id or by words. |
| `list_rules` | List rules, filtered by status, path or words; `view: score` is the scorecard. |
| `propose_check` | Exact edits for a check that enforces a rule outside Claude (see "Back a rule with a check"). |
| `check_rules` | Re-check expiry and staleness on demand. |
| `curate` | Proposed `CLAUDE.md` and memory clean-ups, including retire candidates. |
| `allow_once` | Let one blocked action through after you explicitly agreed. Run the blocked action first (a pass needs a denial from the last 5 minutes); you then approve in Claude Code's own prompt, which shows the exact command or path. The pass covers only that action, once, for 5 minutes, and is checked and used up in one locked write: a second attempt, a different action, an expired pass, a declined prompt or a busy session state all stay denied. |

Works in subagents (each subagent gets its own reminders; blocks apply everywhere; a pass from `allow_once` is session-wide but bound to the one action it was approved for) and after `/compact` or `/clear` (the briefing and reminders come back).

Commands (installed plugin commands are namespaced as `/never-say-it-twice:<command>`; in Claude Code 2.1.339 the short form below also works while no other command has the same name): `/remember <rule>`, `/forget <id or words>`, `/rules [score | filter]`, `/tidy`.

## What it writes, and where

| Path | Committed? | Contents |
|---|---|---|
| `.claude/memory/rules.json` | Yes, meant to be shared | The rules. Changes only when knowledge changes (counters live in `state/`). |
| `.claude/memory/RULES.md` | Yes, for reviews | A readable copy of `rules.json`, regenerated on every change (and at session start if it is missing): active rules grouped by where they apply, plus the last 10 ended. No counters, so a diff shows only changed rules. |
| `.claude/memory/.gitignore` | Yes | Written by the plugin; ignores `log.jsonl`, `state/`, `*.lock`, `*.tmp`. |
| `.claude/memory/failures.json` | Only with `share_failures` | Scrubbed failed commands and error lines. Otherwise this log is `state/failures.json`, ignored. |
| `.claude/memory/state/` | No | `stats.json` (times surfaced, violations, the evidence counters and what `propose_check` generated), `lifecycle.json` (stale overlay and last-seen branch tips, per checkout), `failures.json`, `curate.json` (CLAUDE.md scan cache, hint and retire-candidate clock). |
| `.claude/memory/log.jsonl` | No | Append-only audit of captures, surfacing, expiry, blocks. Written only if `.claude/memory/` already exists. |
| Plugin data dir (`$CLAUDE_PLUGIN_DATA/sessions/`) | No, outside the project | Per-session state: what was shown, pending violations, one-time passes. Dropped after 14 days. Falls back to `state/sessions/` if the variable is unset. Also holds the cached node path. |
| `CLAUDE.md` | By you | Never written by the plugin. Claude edits it with its own `Edit` tool; you approve each change. |

Example rule:

```json
{
  "id": "r_ab12cd34",
  "text": "Use pnpm, never npm install: npm breaks the workspace links.",
  "why": "npm ignores the pnpm workspace protocol",
  "who": "user",
  "when": "2026-12-06T09:41:00.000Z",
  "kind": "constraint",
  "scope": { "commands": ["\\bnpm (install|i)\\b"] },
  "expires": { "type": "until-merged", "branch": "pnpm-migration" },
  "anchors": ["pnpm-workspace.yaml"],
  "enforce": { "mode": "remind" },
  "status": "active"
}
```

**Expiry is conservative.** `until-file-gone` with a wildcard looks at the working tree (a deleted file still in git's index does not count). If the file list is incomplete (no git and a folder too deep or unreadable, or git timed out), the rule stays. A sweep never expires a rule whose `expires` was edited meanwhile. When git can't tell whether an `until-merged` branch was merged (branch gone), Claude asks you, and `update_rule` with `merged: true` ends the rule once you approve it; `expires: null` is refused there.

## Does it work? Saves and the scorecard

Evidence that a rule works is kept in separate counters, never one "saves" number:
- **reminded**: the rule was shown and Claude then used the recommended program, or left a folder alone after reading it. Not proof (Claude may have done it anyway): no 🛡 line, and it never confirms a learned rule;
- **denied**: a block happened;
- **alternative**: after a deny (or after a learned lesson's command failed) Claude did the same kind of task another way. Verified: same session, same agent, within 5 tool calls, same tool family and the same intent (`install`, `test`, `build`, `push`...; for edits the same file), and the new call does not hit the rule. It is linked to the deny or failure it answers; an unrelated successful call is nothing;
- **confirmed**: you confirmed the rule, with `update_rule confirm` (asks you first) or by answering a reminder that was just shown with one of a few whole replies that only point back at it ("yes, always do that", "yes, keep that", "yes, like that from now on"; any other word, such as "yes, always use npm", or a question, "go ahead" or a hedge counts for nothing). It must be the only rule shown: with several shown a reply cannot say which one, so none is confirmed (use `update_rule confirm`).

Only alternative and confirmed count as "rule kept": `🛡 rule kept: use pnpm, not npm (took the allowed way after a block or failure)` the first time per rule per session, and `🛡 last session: 3 rules kept, 1 break` when a session starts.

`/rules score` (counts for this project only, even though projects share the plugin's data folder) lists every rule with how often it was shown, reminded, denied, alternative, confirmed and broken, worst first, and says what to do about it:

```
r_ab12cd34  shown 14 · reminded 3 · denied 2 · alternative 2 · confirmed 0 · broken 2 · block · last 2026-12-05  Use pnpm, never npm ✔ backed by package.json
r_cd34ef56  shown 12 · reminded 0 · denied 0 · alternative 0 · confirmed 0 · broken 0 · remind · last 2026-12-03  Run lint before commit → retire? shown 12×, no sign it helped, never broken: /forget r_cd34ef56
Totals: 26 shown, 3 reminded, 2 denied, 2 alternative, 0 confirmed, 2 breaks, 1 blocking
Context used: this session ~1.2K (9 messages added) · avg ~1.4K/session (cap 6.0K)
```

When a rule with a forbidden command is saved, the reply also shows a dry run against this session's commands: `would have matched: npm i, npm ci`, `would not match: pnpm install` (from this session's recent commands and the failure log), and a warning if the rule would block the tool it recommends.

## Back a rule with a check

A rule only Claude follows is weak. For four kinds of rule the plugin can propose a check that works for people and CI too, as exact edits Claude applies with its own `Edit`/`Write` (you approve each; the plugin never writes project files itself):

| Rule | Check |
|---|---|
| use one package manager, not another | a `preinstall` script in `package.json` that fails the install under any other (only if the package is `"private": true`: a published package would run it for everyone who installs it) |
| no push to main, no force push | one `.githooks/pre-push` for all your push rules (you run `git config core.hooksPath .githooks` once per clone) |
| never commit `.env` | `.env`, `.env.local`, `.env.*.local` in `.gitignore` (`.env.example` stays committable) |

Existing files are never overwritten: if you already have a pre-push hook, husky or a `core.hooksPath`, the plugin only shows the lines to add by hand. Ask for a check with `propose_check`; a blocking rule offers it once per session, and `/tidy` lists the rules a check fits. Afterwards Claude records `backed_by`. That counts only when the check is **installed** (the hooks folder is set and the hook executable; the `preinstall` script is in `package.json`; the `.gitignore` lines are there and `git check-ignore` agrees), **unchanged** (the file equals, byte for byte, the text the plugin generates from your rules now; nothing stored in the project, such as `stats.json`, decides what is run, so an edited or foreign file, or a repo that ships its own scripts, is never executed, and a rule id with odd characters gets no check; rules that share one pre-push hook are each proven against that one generated hook, and changing a rule's text makes the installed hook stale) and **tested** on a case it must refuse and one it must allow (the hook is run with a forbidden and an allowed push on stdin, no shell, in the project folder, with a 1 s timeout per step; the install script with the forbidden and the allowed package manager). Re-checked at session start (at most 2 s in total, skipped while the files involved are unchanged) and by `list_rules`. Only then is the rule left out of the briefing (it still reminds and blocks at action time either way). Until then it is briefed as before and `list_rules` says why, e.g. `backed by .githooks/pre-push (not installed: run git config core.hooksPath .githooks)`. The test of a force-push hook needs a commit that is not an ancestor of HEAD: it is created in a temporary object folder (the project's `.git` is only read, nothing is written there) and removed afterwards. Each step runs in its own process group that is killed when the step ends, so a hook that leaves a child behind leaves nothing running. `.git/hooks/pre-push` counts as installed only while `core.hooksPath` is unset (git's own rule).

## Learned rules

A rule Claude inferred (not one you stated) starts on probation: it reminds, and breaks are counted, but it never blocks (even if it was saved as blocking, until you confirm it), and it is briefed as `(learned)`. It becomes a normal rule when you confirm it (`update_rule confirm`, or "yes, always do that" right after its reminder) or, for a lesson ("`X` fails, use `Y`"), when `Y` has worked twice after `X` failed, each time a verified alternative to a different failure. Reminders, unrelated successes, saying the same text again with `remember` (it is auto-approved) and `status: "active"` never lift it. After 30 days with no show, evidence or break it is retired (`🍂 retired 1 unused learned rule`). Rules that existed before are not affected.

## Cost

No model calls, no network. What the plugin adds to Claude's context is counted per session (`/rules score` shows it) and capped at 6000 characters (about 1.5K tokens). Past the cap, plain reminders and topic recall stop (Claude is told once); every rule that forbids something keeps speaking, so a break can still be counted, and so do blocks, lessons and the capture nudge. A `/compact` or `/clear` starts the count again.

## Secrets

Every file the plugin writes has one writer (`solution/src/store/persist.ts`) that applies one policy for that kind of data, and a test fails if any other module writes files (only the lock file and the constant `.gitignore` for `.claude/memory/` are written elsewhere). Redaction happens before any clipping. What is tested (synthetic secrets, built at runtime): `test/scrub.test.ts` (the detectors and the `.env` reader), `test/persist.test.ts` (one test per file type), `test/output-scrub.test.ts`, and `test/secrets.e2e.test.ts`, which drives the real hooks and MCP server with secrets planted in `.env` files, `.envrc` and the process environment, and checks that no planted value is in `.claude/`, the plugin data folder, or anything the plugin printed.

**Which `.env` values are known secrets.** In `.env`, `.env.*` (not `.example`, `.sample`, `.template`, `.dist`) and `.envrc`, at any depth up to 6 folders (skipping `.git`, `node_modules`, `vendor`, `dist`, `build`, `.venv`, `venv`, `env`, `target`, `.next`, `coverage`, `__pycache__`, `.cache`; at most 3000 folders; symlinks are not followed): every value of a secret-named variable (name contains `KEY`, `TOKEN`, `SECRET`, `PASS`, `PASSWORD`, `PWD`, `PIN`, `OTP`, `SALT`, `COOKIE`, `SIGNATURE`, `AUTH`, `CREDENTIAL(S)` or `PRIVATE`, followed by `_`, a digit or the end) of 4 or more characters, digits included; a URL's user and password from any variable (4+); and any other variable's value only when it is 8+ characters and not a plain word, a number, a path, a hostname or IP, or a config word (`true`, `production`, `localhost`, ...). So `PORT=3000` and `GIT_BRANCH=main` are left alone and `DB_PASS=hunt3r` is not. Quoted, multi-line, `export` and `KEY: value` forms are read; the strings inside a JSON value and parts of 6 or more characters of a value follow the same rule as their variable. The walk is kept for the life of the process (the MCP server refreshes it every 30 s). Values of secret-named environment variables of the running process (and `*_URL`/`*_URI`/`*_DSN` variables holding a URL password) count the same way; path variables such as `GIT_ASKPASS` do not. A value under 8 characters is matched as a whole token (so `3000` leaves `30001` alone).

**Redacted** (becomes `[secret removed]`): known key shapes (private keys, `sk-` keys, GitHub/GitLab/npm/Slack/Stripe/Google tokens, AWS key ids, JWTs), values assigned to secret-named variables, credentials in URLs, `Authorization`/`Bearer` headers and CLI flags, long high-entropy strings, and known `.env` values, in every string value and object key written to `rules.json`, `RULES.md`, session state, failures, stats, the audit log, the CLAUDE.md cache and lifecycle state, and in everything hooks and MCP tools say.

**Refused** (the whole record is not kept):
- a new or edited rule whose text, reason, scope or other free text holds a `.env` value: the reply names the variable (`use $DB_PASS`) and asks Claude to restate the rule. Text that did not change is not checked again;
- a rule that is mostly secret once scrubbed, or whose command regex would be touched by redaction (a mark inside a regex would change what it matches; a stored rule loses that regex, and a derived matcher is re-derived);
- **all or nothing:** when a new or changed rule is refused, nothing is written for that call (`rules.json`, `RULES.md` stay as they were; only an ids-only `store-refused` line is logged), so a refused replacement never supersedes the old rule;
- a CLAUDE.md line that holds a `.env` value (it is not cached and never becomes a rule).

Bash samples and failed commands are **redacted** (the command is scrubbed before it is stored); the persistence layer drops one that still holds a `.env` value.

**Not kept at all:** the text of your prompts (the Stop nudge says "your last message" without quoting it); `stats.json` records a command family (`npm install`) instead of the command. Hand-edited records that fail validation are scrubbed in every field, with no exemption.

**What this cannot guarantee.** The plugin's checks (and this repo's `./check`) cannot know every secret an arbitrary project might persist: a secret that matches no known shape and is in no `.env` file is invisible to them. Put such values in a `.env` file, or do not paste them into the chat.

## Network

None. The plugin makes no network calls and has no runtime dependencies. git runs locally only, without a shell and with a short timeout: `rev-parse`, `symbolic-ref`, `for-each-ref`, `merge-base`, `diff`, `log`, `reflog`, `ls-files`, and for checking a backed rule `config`, `check-ignore` and `commit-tree` (into a temporary object folder). The only other processes are the checks described in "Back a rule with a check": the generated pre-push hook and a `node -e` run of the install script, in the project folder, each with a 1 s timeout.

## Settings

| Option | Default | Effect |
|---|---|---|
| `auto_approve_memory_tools` | `true` | Saving and looking up rules run without a permission prompt; forgetting, changing a rule and allowing a blocked action once always ask you. They only touch `.claude/memory/`. Set `false` to be asked each time. |
| `share_failures` | `false` | Keep the failure log in the committable `.claude/memory/failures.json`. |

Both are plugin options (`userConfig`). Precedence is environment variable, then `.claude/memory/config.json`, then the plugin option:

| Setting | Env | `config.json` key |
|---|---|---|
| auto-approve | `NSIT_APPROVE_MEMORY_TOOLS` | `approveMemoryTools` |
| share failures | `NSIT_SHARE_FAILURES` | `shareFailures` |

Values: `true/false`, `auto/ask`, `1/0`, `yes/no`, `on/off`. `NSIT_NODE` points the launcher at a node binary.

## Hook speed

A hook is one Node process (about 25 ms bare startup, 55-60 ms with the plugin loaded). A PreToolUse reads the rules once, writes the session file once (call count, Bash sample, pass use, shown rules and the context meter in one locked write), and waits for locks only within a shared 1.2 s budget (at most 300 ms per wait); a deny never depends on a write, and a pass is only given when its use is written. A command is parsed whole (linear) and each pattern runs on one simple command at a time, clipped to 2 KB; a simple command longer than that outside quotes cannot be checked, so while any blocking rule is live it is denied and never gets a pass. A rule is read from at most 2 KB of text and 32 command patterns, and at most 500 rules (newest first) are evaluated per call. Command patterns are at most 200 characters and are compiled with V8's linear-time regex engine (the `l` flag, enabled by the plugin at startup; available from Node 20): lookaheads and backreferences cannot be matched in linear time, so they are refused on write and switched off when stored (`list_rules` says so); a lookbehind and ordinary quantifiers are fine. If a Node build lacks the engine, a stricter syntactic check applies instead (no nested or optional quantifiers inside a repeated group, at most 2 open-ended quantifiers per alternative).

`node scripts/bench.mjs [runs] [fixtures]` measures the launcher and hooks, sequentially and with 8 parallel agents (one shared session, told apart by `agent_id`, so they contend for the same session file). Cases: PreToolUse as a plain Bash call, as a deny by a block rule, and as a call covered by a pass (sequential only: a pass is used up by one call). Fixtures: empty; ordinary (30 rules, 100-line CLAUDE.md, 2k files); large (500 rules, 1k-line CLAUDE.md, 20k files); huge (600 rules, so 100 are left out). Three runs of 24 calls per cell, AMD Ryzen 7 3800X (8 cores), Linux 7.0, Node 26.14, p50 / p95 in ms, the three runs given as run1 | run2 | run3:

| ordinary fixture | sequential | 8 parallel |
|---|---|---|
| SessionStart | 83/115 \| 83/108 \| 83/122 | 138/159 \| 122/154 \| 110/140 |
| UserPromptSubmit | 63/77 \| 63/68 \| 64/75 | 96/115 \| 80/108 \| 93/107 |
| PreToolUse | 66/105 \| 65/69 \| 66/104 | 96/125 \| 99/144 \| 103/156 |
| PreToolUse, deny | 70/76 \| 67/120 \| 65/69 | 99/129 \| 98/123 \| 99/149 |
| PreToolUse, with a pass | 68/76 \| 69/85 \| 67/77 | not run |
| PostToolUse | 64/84 \| 64/83 \| 66/100 | 93/123 \| 89/107 \| 79/97 |

Other fixtures, PreToolUse sequential p50 / p95: empty 49/65, 46/49, 49/77 (8 parallel p50 about 68); large 112/183, 123/179, 131/199 (8 parallel p50 about 175-190); huge (600 rules) 118/151, 113/145, 111/143 (8 parallel p50 about 175-205). A deny costs about the same as an allow; a pass about 20-30 ms more on the large fixtures. SessionStart on the large fixtures is about 335-365 ms p50 sequentially (it scans 1k CLAUDE.md lines and the files for anchors).

The numbers move by 10-20 ms between runs and p95 over 24 samples is one or two slow processes, so read the p50. The launcher no longer forks on the way to node (one fewer `cat`, `dirname`, `mkdir` and `chmod` per call), and sets `NODE_COMPILE_CACHE` in the plugin data folder, which Node 22.1+ uses; an ordinary PreToolUse is now 65-66 ms p50 against 83 in the earlier measurement, but that was taken on another day and the changes were not measured one by one, so how much each contributes is not known. The earlier target of a warm PreToolUse p95 under 100 ms is reported, not enforced: it is met on the empty project and on the ordinary fixture in only some runs (69-105 ms), because most of it is process startup.

## Limits

- Capture is phrase-based and heuristic. A decision stated in an unusual way may be missed; the `Stop` hook gives one second chance, and `/remember` always works.
- Block matching reads shell commands with a small reader (quotes, heredocs, redirects, `&&`, `;`, `|`, `$( )`). Variables, aliases, `cd`, `sh -c "…"` and scripts are missed. Only the forbidden form is derived from a rule, so false denials are rare but a determined workaround gets through.
- A `CLAUDE.md` line is enforced only when a forbidden form can be derived from it (a known tool such as npm or pnpm, a backticked command, or an edit clause naming a path); "always do X" lines are left to Claude. A user correction counts only right after an action that hit a rule and was not already counted; an action the prompt itself asks for is never a break (unless the rule is already blocking: then `allow_once` is the way).
- A plain `git push` while on main is not caught: the command alone does not tell. `git push origin main` is.
- Failure-to-lesson pairing has no real shell parser (no subshells, only `sudo -u/-g` flags). Claude still judges each candidate.
- Squash and rebase merges are detected by comparing the branch's files with the default branch. If main later edits those same files, the merge is hidden and the rule stays active until the next sweep or `update_rule`.
- Anchors support two levels (`package.json#scripts.test:unit`) and file paths.
- `/tidy` and the conflict check compare words, not meaning, so Claude asks you before editing a line it flags.

### What counts as a break

A rule can only enforce these actions (one table in `src/enforce/actions.ts`; remember and update_rule refuse any other tool, and Glob and Grep only remind):

<!-- enforce-table -->
| Action | Tools | Matched by | What counts |
|---|---|---|---|
| run | `Bash` | commands | a command whose start matches a regex |
| write | `Edit`, `Write`, `MultiEdit`, `NotebookEdit`, `Bash` | paths | an edit, or a Bash rm/mv/cp/redirect/sed -i onto a matching path |
| commit | `Bash` | paths (tools: []) | git add / git commit of a matching path |
| read | `Read` | paths | reading a matching file |
<!-- /enforce-table -->

- A break is counted only after the rule was shown to Claude, and at most once per rule per turn.
- Not counted: an action the prompt itself asks for; "yes" to a question Claude asked; the undo after a user correction.
- The 2nd break blocks the rule; an absolutely worded rule ("never ever") blocks at once.
- `CLAUDE.md` lines count too. A line is read as a forbidden form only when that is clear: a known tool (`use pnpm, not npm` bans `npm`, and `npm run build` only that form), a backticked command, an edit or commit clause naming a path, or a template for four rules (push to main, force push, `sudo`, committing `.env`). A line never bans the tool it says to use.
- A rule's `scope` only says where it is shown. What counts as a break is its `enforce.match`, or a negative clause read from the text (`never edit docs/generated/`, `not npm`); a positive rule such as "use sentence case in docs/" never counts a break. `remember` stores the form it read in `enforce.match` (marked `derived`: a new text from `update_rule` reads it again, and drops it when the new wording is positive). "Not every/all/always/only…" is no ban, and a path followed by "that/which/with/using" (or a word and then "manually") is a qualified action, not the whole path. A rule saved earlier that only blocked through its path scope is read once: the form is stored, or it becomes a reminder and the next briefing says so.
- A blocking `CLAUDE.md` rule says which line it came from, and is tied to it: `rules.json` keeps `source` (`file`, `line`, `hash` of the line's words). If the line is reworded or removed the rule stops applying at once, in this checkout only: `rules.json` is not changed (a branch that still has the line keeps its rule), the next session says so once, and the rule's count is forgotten, so a line that comes back starts with none. If the line only moves, even to another loaded file, the rule, its id and its count stay.
- `/forget <id>` retires a rule that was read wrongly.

### Recall: ranking, budget, project instructions (S21)
- **What is shown first:** rules that forbid something, then lessons, then rules that matched by path, by command, by topic; ties go to the rule broken more often, then the newest. One renderer serves the briefing, prompt recall and `PreToolUse` recall: it adds only whole entries that fit (at most 3 per tool call or prompt, 12 in the briefing, about 4,000 characters per message). A forbidding rule is never skipped for a shorter positive one.
- **Seen means shown:** only rules that were rendered are marked as seen. The rest stay unseen and are named in one line, `+3 more rules apply here (r_ab12, r_cd34, r_ef56): list_rules for the text.` (also for what the 6,000-character session cap holds back; forbidding rules and lessons still speak past it). A resumed session is briefed with what did not fit before.
- **A prompt that names a path:** a backticked token that looks like a path or exists in the project, or a word with a `/` or a file extension that exists in the project. A rule scoped to paths is then recalled by topic only if a named path is in its scope; unscoped rules keep topic recall, and a prompt with no path is unchanged.
- **Project instructions, supported subset:** the root `CLAUDE.md` and `.claude/CLAUDE.md` apply to the whole project. A `.claude/rules/*.md` file with `paths:` in its front matter (a list, an inline list or one comma-separated line) applies only to those paths: its forbidding lines hold only there: they remind there and, once blocking, deny only there (an edit inside the paths, or a command that runs in a folder inside them, `cd`s into one, or names a path inside them; only the part of a chain that has the forbidden form counts). An empty `paths:` list means the whole project. Not supported: nested `CLAUDE.md` files in subfolders, `@imports`, `CLAUDE.local.md` (not read at all: it is personal and gitignored, while a line that escalates to a blocking rule is stored in the committed `rules.json`, so reading it would put personal instructions into the repo), and YAML in `paths:` beyond a flat list.

## Development

```
cd solution && npm install && npm run check
```

`check` runs `tsc --noEmit`, the esbuild bundle, the Node test runner, a `dist/` freshness check and an end-to-end run of the real hooks and MCP server (`scripts/e2e.mjs`). After changing `src/`, run `npm run build` and commit `dist/nsit.mjs`; the hooks run that file, not the sources.

Layout of `solution/src/`: `cli.ts` (entry), `config.ts` (settings), `hooks/` (one file per event), `mcp/` (server, tools), `store/` (schema, rules.json, paths, lock, lifecycle overlay), `state/` (session, stats), `capture/` (phrase detection), `recall/` (scope matching, selection, formatting), `lifecycle/` (git, anchors, sweep), `learn/` (failed-command lessons), `curate/` (`CLAUDE.md` comparison, `/tidy` report), `enforce/` (match, violations, saves, checks, dry run, block), `secrets/` (scrubber), `util/` (audit log). Also `commands/`, `hooks/hooks.json`, `.mcp.json`, `scripts/run.sh`.

## Extensions shipped

- **A failing command becomes an instruction.** A Bash command that fails and is followed by a similar one that works is paired, scrubbed and offered to Claude, which saves a `lesson` rule scoped to that command and naming the working form. A blocked lesson tells Claude what works instead.
- **Retire instructions that never matter.** `/tidy` lists active path- or command-scoped rules that have never been surfaced or broken for 60 days, as candidates to retire. Retiring is `update_rule status: retired`, with your approval.

## License

MIT, see [LICENSE](LICENSE).
