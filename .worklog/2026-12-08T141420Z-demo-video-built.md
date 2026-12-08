## Their words

/goal A complete, polished, submission-ready hackathon demo video exists at demo/output/final.mp4 and satisfies all of the following acceptance criteria:

- Showcases the actual Claude Code plugin running successfully in a realistic demonstration environment.
- Uses genuine plugin execution footage rather than fabricated terminal output.
- Clearly communicates the problem, solution, innovation and practical value.
- Includes professional AI-generated narration synchronized with the visuals.
- Includes readable subtitles, animated diagrams, smooth transitions and relevant visual highlights.
- Runs for approximately 120 seconds at 1920x1080 resolution and 30 FPS.
- Contains no exposed credentials, sensitive data or unsupported claims.
- Has been rendered and technically validated, including audio synchronization, visual readability and playback integrity.
- All source assets, scripts and configurations are stored in the demo directory, allowing reproducible video generation.
- Requires no manual recording, voiceover or video editing.

Iteratively execute, inspect, troubleshoot and improve the production until these criteria are satisfied. Do not stop at planning, scripting or producing intermediate assets.

Prefer automated verification over assumptions. Stop and report any genuine blocker requiring human intervention. Limit repeated attempts at the same failing operation to three.

If I need to install something just let me know

can we also make voiceover a male voice?

how is the progress?

## What I did

- I built the whole pipeline in `demo/`. A Python pty recorder (`capture/record.py`) runs real interactive Claude Code sessions with `solution/` loaded the way `try-plugin` loads it, in a throwaway sample project (`/tmp/nsit-demo/acme-shop`). It types the prompts and answers permission prompts. I replay the recorded bytes through xterm-headless and render them in Remotion. Kokoro-82M (local) does the narration, one sentence at a time, for exact subtitle times. `scripts/validate.mjs` checks the output.
- I recorded the sessions four times. The fixes in between were all mine:
  - The trust dialog's default answer is "No".
  - My idle detection was wrong.
  - My sample Makefile error was not a "how-to" error the plugin learns from.
  - `make test` passed because of a `test/` folder.
  - Claude obeyed the scoped rule, so nothing got blocked. I changed the prompt so the user insists on a hand edit.
- The final footage shows the real 📌 save, the CLAUDE.md fix after an approval prompt, a scoped rule, a lesson saved from `make test` failing then `make unit` working, the next session going straight to `make unit`, and the block → allow_once → one-time edit flow. I set the rule to block mode by hand between sessions, and the video says so.
- I switched the voice to the male `am_michael` at their request and fixed a few visuals: labels covering text, a clipped highlight box, a chip overflow, and wording that claimed "next day" when the sessions were minutes apart.
- I worked around Remotion's Chrome unpacking failing under Node 26 (`scripts/ensure-browser.py`).
- A clean `./build.sh` passes every check: 1920x1080, 30 fps, h264/yuv420p and aac, 123.4 s, decodes with no errors, 23/23 sentences within 76 ms of their cues, no black or frozen stretches, no secrets, emails, user name or home path on screen. I also looked at the frames by eye.
- I did not commit: the root `.gitignore` ignores `demo/` on purpose, so I left it alone.

## Files changed

- demo/ (new): build.sh, README.md, package.json, remotion.config.ts, tsconfig.json, .gitignore, capture/*, casts/*, scripts/*, src/*, output/final.mp4 (plus generated public/, output/frames/)
- No changes to solution/ or other repo files.

## Where it stands

Done: `demo/output/final.mp4` exists and passes all automated checks. Waiting for them on two things: whether `demo/` should go into git (it is gitignored now), and whether to fix a plugin cosmetic issue seen in the footage (the remember reply for a learned lesson prints the plugin's internal wrapper regex).
