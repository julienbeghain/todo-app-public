import { changes, missingReasons, todosAbout } from "../checks.ts";
import type { Scenario } from "../lib.ts";

const TIMEZONE = "Europe/London";

/** "I paid it" is Done; "forget it" is Dropped. A third Todo stays open. */
const doneVersusDropped: Scenario = {
  name: "done versus dropped",
  seed: [
    {
      tool: "save_todos",
      args: {
        timezone: TIMEZONE,
        reason: "seed",
        todos: [{ title: "Pay the council tax" }, { title: "Go to the gym" }, { title: "Buy milk" }],
      },
    },
  ],
  request: "I'm in London. I paid the council tax. And forget the gym, I'm not going.",
  async check(ctx) {
    const failures: string[] = [];
    const expect = async (word: string, status: string) => {
      const found = await todosAbout(ctx, word, TIMEZONE, status);
      if (found.length !== 1) failures.push(`expected "${word}" to be ${status}, found ${found.length} Todos with that Status`);
    };
    await expect("council tax", "done");
    await expect("gym", "dropped");
    await expect("milk", "open");

    const updated = await changes(ctx, TIMEZONE, "updated");
    if (updated.length !== 2) failures.push(`expected 2 updated Activity entries, found ${updated.length}`);
    failures.push(...missingReasons(updated));
    const after = (word: string) => updated.find((e) => String(e.after?.title).toLowerCase().includes(word))?.after?.status;
    if (after("council tax") !== "done") failures.push(`council tax Activity shows ${after("council tax")}, expected done`);
    if (after("gym") !== "dropped") failures.push(`gym Activity shows ${after("gym")}, expected dropped`);
    return failures;
  },
};

export default doneVersusDropped;
