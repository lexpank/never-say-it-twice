## Their words

/goal A submission-ready demo/output/final-v2.mp4 has been rendered and validated against the V2 production brief. The original video is preserved. V2 has a genuine enforcement cold open, readable focused terminal footage, clear cross-session transitions, visible persisted memory, a compelling Remember-Learn-Enforce narrative, synchronized AI narration and captions, normalized audio, verified technical claims, and reproducible production assets. Complete the V1-versus-V2 review and validation report. Inspect and fix deficiencies rather than stopping at the first successful render. Stop and report genuine blockers requiring human intervention.

[pasted: V2 production brief for the demo video (narrative, terminal composition, persisted state, cross-session, enforcement, visuals, audio, claim verification, closing, workflow, deliverables, security constraints), about 150 lines]

## What I did

- Preserved V1. `demo/output/final.mp4` is unchanged, and I also copied it to `final-v1.mp4`. V1 measured -24.3 LUFS.
- Recorded one extra genuine session (session D) in the throwaway sample project. The next session's hand edit of total.js is blocked again by the same rule, and the new allow_once request is cancelled, so the one-time pass is shown to be used up. I added it to `capture/record-all.sh`.
- Ran the plugin's real SessionStart hook on an isolated copy of the sample project (`capture/briefing.sh`) to show what session 02 starts with.
- Built `scripts/evidence.mjs`, which pulls the real `rules.json`, CLAUDE.md before/after and the briefing into the V2 cards. Nothing on the cards is typed in by hand.
- Wrote the V2 narration and a new `FinalV2` Remotion composition:
  - a cold open on the real denial;
  - REMEMBER → LEARN → ENFORCE;
  - camera zoom onto the evidence (29–30 px text);
  - session transition cards;
  - rule and diff cards;
  - a "blocked again" scene;
  - a before/after close.
- Added two-pass loudness normalization (`scripts/loudnorm.mjs`).
- Extended `scripts/validate.mjs`: file parameters, loudness, true peak and a clipping check.
- Added a local Whisper intelligibility check (`scripts/asr-check.mjs`).
- Added `build-v2.sh`.
- Rendered a preview, looked at the frames and fixed what I found:
  - the zoom pushed text off the frame edges;
  - the terminal ran under the captions;
  - the CLOSED stamp covered the session number;
  - the expiry wording was vague;
  - one chip overstated where the pnpm answer came from.
- Whisper found three pronunciation problems: pnpm, "and why", and "Claude fixes". I rewrote those lines and rebuilt.
- Final: 119.6 s, all checks pass:
  - 21/21 sentences in sync (worst 63 ms);
  - -16.07 LUFS, true peak -1.26 dBTP, no clipping, no secrets;
  - 0.8% word error rate.
- Checked every claim against the code, the tests and the recordings.
- Wrote `demo/docs/v1-review.md`, `storyboard-v2.md` and `validation-v2.md` (the V1-vs-V2 comparison and claim table), and added a V2 section to `demo/README.md`.
- I did not change the plugin. I did not commit, because `demo/` is still in the root `.gitignore` line they added.

## Files changed

- demo/output/final-v2.mp4 (new), demo/output/final-v1.mp4 (copy of V1)
- demo/build-v2.sh, demo/scripts/evidence.mjs, demo/scripts/loudnorm.mjs, demo/scripts/asr-check.mjs (new)
- demo/scripts/validate.mjs, demo/scripts/narrate.mjs, demo/scripts/find-marks.mjs
- demo/capture/d-again.json, demo/capture/briefing.sh (new), demo/capture/record-all.sh
- demo/casts/d-again.cast, rules-after-d.json, briefing-b.json, CLAUDE-before.md, CLAUDE-after.md (new)
- demo/src/v2/ (VideoV2.tsx, Kit.tsx, script-v2.json, timeline-v2.json, evidence.json), demo/src/Root.tsx, demo/src/Terminal.tsx
- demo/docs/v1-review.md, storyboard-v2.md, validation-v2.md (new), demo/README.md, demo/.gitignore

## Where it stands

Done. V2 is rendered and validated, and the reports are written. There are no blockers. Known limits are listed in validation-v2.md: the TTS voice quality, and that the session 02 pnpm answer is also backed by the fixed CLAUDE.md. Nobody has listened to the audio yet; only the machine transcript check has been run.
