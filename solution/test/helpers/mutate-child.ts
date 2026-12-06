// Child process for the concurrent-write test: adds one rule to the store at argv[2].
import { mutate, newId } from "../../src/store/store.ts";

const root = process.argv[2]!;
const n = process.argv[3]!;
mutate(root, (rules) => ({
  rules: [
    ...rules,
    {
      id: newId(),
      text: `parallel rule ${n}`,
      who: "claude",
      when: new Date().toISOString(),
      kind: "decision",
      scope: {},
      status: "active",
      stats: { surfaced: 0 },
    },
  ],
  value: null,
}));
