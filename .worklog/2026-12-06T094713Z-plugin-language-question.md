# Which language plugins use by default

**Their words:**

What is the default language to use for claude plugins? I have installed nvm and node 26

**What I did:**

- I explained that plugins have no default language. A hook is any command that reads JSON on stdin and writes JSON on stdout. The docs examples are mostly bash+jq and Python, and Node is common too, especially for MCP servers.
- I checked node on this machine: v26.14.0 is installed under nvm, but `node` isn't on PATH in my session or in plain non-interactive bash or sh. Hooks may well run like that, so a `node` hook could fail here and on a judge's machine.
- I described the trade-off and the options. I didn't change the plan yet.

**Files changed:** none (besides this log entry)

**Where it stands:** a question answered; waiting for them to choose the language (plan §8 Q1).
