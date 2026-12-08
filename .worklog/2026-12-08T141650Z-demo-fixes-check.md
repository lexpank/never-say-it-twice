**Their words:**
[pasted: my earlier list of three demo fixes ("next day" wording, two highlight labels covering text, PostToolUseFailure missing from the hook list), about 10 lines]

**What I did:**
I went to make the three changes in demo/, but found a second Claude session running, with the demo sources changed after my review: scenes.ts and Terminal.tsx at 15:08, and a re-render at 15:13. To avoid two sessions editing the same files, I changed nothing. I checked the new frames instead:
- "next day" is now "next session", and "learned yesterday" is now "the saved lesson". Done.
- The "the saved lesson" label now sits beside its box. The "asks you first" label still covers "confirmation for this" at about 1:35.
- The hook chips in Scenes.tsx still leave out PostToolUseFailure.

**Files changed:** none

**Where it stands:** waiting for them: two of the items are still open in the other session's work; they can pass those on, or tell me to make the changes once that session has stopped.
