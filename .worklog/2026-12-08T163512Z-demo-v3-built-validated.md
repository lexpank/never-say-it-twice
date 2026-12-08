## Their words

[pasted: "Task: Final polish of Never Say It Twice — hackathon demo V3" brief (opening, causal evidence of plugin memory, memory lifecycle visuals, terminal composition, enforcement climax, positioning, narration/audio, ending, duration, QA, deliverables), about 200 lines]

Goal set: Produce and validate demo/output/final-v3.mp4 according to the final refinement brief. Preserve V1 and V2. Improve the opening, establish stronger causal evidence of plugin memory retrieval, clarify the enforcement lifecycle, fix visual composition issues and provide a readable branded closing. Maintain genuine execution footage, synchronized AI narration, approximately -16 LUFS audio and a duration below 120 seconds. Compare V3 against V2 and revert changes that introduce regressions. Deliver the finished MP4, reproducible assets, changelog and validation report. Stop when the acceptance criteria are satisfied or a genuine blocker requires human intervention.

## What I did

- **Controlled test.** I recorded new genuine sessions in an isolated throwaway project (`capture/record-control.sh`). The user states a decision that no repo file mentions (PRs go to develop). Then two fresh sessions on identical files ask the same question.
  - Without the plugin, Claude answered "main".
  - With the plugin, it answered "develop", citing project memory.
- **Lesson control.** A no-plugin session on a copy of the main project also ran `make unit`, from the Makefile. So I dropped V2's implied claim that the lesson changed the behavior. V3 says the lesson is cited, with an on-screen footnote.
- **Recorder option.** I added a `"plugin": false` option to the recorder.
- **Evidence script.** I added `scripts/evidence-v3.mjs`. It takes the plugin's own scope wording from its 📌 replies and refuses to build if the control project isn't clean.
- **V3 composition (`src/v3/`, `build-v3.sh`):**
  - a focused cold open with a three-line overlay;
  - a defensible problem line and "project memory layer" positioning;
  - field-by-field rule and lesson cards;
  - the controlled-test scene with a lifecycle strip;
  - the enforcement state strip;
  - faint tips and spinner lines, and the terminal clipped below the header;
  - a four-way knowledge panel with "not a security sandbox";
  - a closing screen that holds about 6 s.
- **Shared code.** I extended `Terminal.tsx` with backward-compatible row dimming, and parametrized `asr-check.mjs`.
- **Review and fixes.**
  - I rendered a 720p preview, looked at frames and stills, and fixed what I found: the split-screen answers out of frame, the cold-open context and overlay placement, the "e.g." cut, late field cards, the empty typing area, and small pills.
  - The speech check found three misheard phrases; I reworded them.
  - I trimmed padding to reach 117.2 s, then rebuilt and checked the final frames.
- **Final result:**
  - all checks pass: 22/22 in sync (worst 63 ms); -16.08 LUFS; true peak -1.46 dBTP; no clipping; full decode; no secrets;
  - 1.1% word error rate.
- **Docs.** I wrote `demo/docs/changelog-v3.md`, `evidence-v3.md` and `validation-v3.md` (with the V2-vs-V3 regression review), and added a V3 section to `demo/README.md`.
- **Untouched:** V1 and V2. I did not change the plugin and did not commit (`demo/` is still in the root `.gitignore`).

## Files changed

- demo/output/final-v3.mp4 (new)
- demo/src/v3/ (VideoV3.tsx, Kit.tsx, script-v3.json, timeline-v3.json, evidence.json) (new), demo/src/Root.tsx, demo/src/Terminal.tsx
- demo/capture/record-control.sh, demo/capture/control/*.json (new), demo/capture/record.py
- demo/casts/ctl-remember.cast, ctl-ask-off.cast, ctl-ask-on.cast, ctl-tests-off.cast, control-evidence.json (new)
- demo/scripts/evidence-v3.mjs (new), demo/scripts/find-marks.mjs, demo/scripts/asr-check.mjs
- demo/build-v3.sh (new), demo/README.md, demo/.gitignore
- demo/docs/changelog-v3.md, evidence-v3.md, validation-v3.md (new)

## Where it stands

Done. V3 is rendered and validated; V1 and V2 are preserved. There are no blockers. Limits are listed in validation-v3.md:
- the controlled test is one run per condition;
- nobody has listened to the audio yet;
- V2's flow diagram was replaced by the knowledge panel, which is a possible small trade-off.
