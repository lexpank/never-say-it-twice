**Their words:**
[pasted: the organizers' submission questions: plugin folder, whether ./check passes, whether the plugin calls a model or the network, about 10 lines]

**What I did:**
I ran `./check` on main. It found no FAIL and 1 WARN: 9 of 117 work log entries are not committed, which are the 8 video entries they chose to leave out plus a new one. I confirmed that plugin.json sits in `solution/.claude-plugin/`. I searched the plugin's source and bundle for model or network use: the only outside processes are local `git` (for merge expiry) and the plugin's own check scripts, run in the project with a time limit. There are no model calls and no network calls. I sent them answers for the three questions.

**Files changed:** none

**Where it stands:** done: the answers are in my reply.
