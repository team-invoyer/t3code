import { describe, expect, it } from "vite-plus/test";

import { letsCommandsRun, seenLines } from "./liveCommands.ts";

describe("which answer lets commands run", () => {
  it.each([
    ["Put it live", true],
    ["Works", true],
    ["Works, live when Mac B is on", true],
    ["Go ahead", true],
    ["Not yet", false],
    ["Works, not live yet", false],
    ["Not right", false],
    ["", false],
    // Typed by the owner, any words can be read as a yes. Only the exact label is a no.
    [" put it live ", true],
    ["Put it live.", true],
    ["yes", true],
    ["ok go", true],
    ["not yet", true],
    ["What does the second one do?", true],
  ])("%j: %j", (answer, runs) => {
    expect(letsCommandsRun(answer)).toBe(runs);
  });
});

describe("the lines the owner has seen", () => {
  const lines = (shown: string) => [...shown].map((line) => line === "x");
  const watched = () => {
    let now = 1_000;
    const seen = seenLines(() => now);
    return {
      look: (shown: string, afterMs = 0) => {
        now += afterMs;
        seen.look(lines(shown));
      },
      missing: (afterMs = 0) => {
        now += afterMs;
        return seen.missing();
      },
    };
  };

  it("are all of them where they fit, at once", () => {
    const { look, missing } = watched();
    // Not drawn yet: nothing is known.
    expect(missing()).toBe(0);
    look("xxx");
    expect(missing()).toBeNull();
  });

  it("miss what was never on screen, wherever the list was scrolled to", () => {
    const { look, missing } = watched();
    look("xx....");
    expect(missing(60_000)).toBe(2);
    // From the top to the end, past the middle.
    look("....xx");
    expect(missing(60_000)).toBe(2);
    look("..xx..");
    expect(missing(500)).toBeNull();
  });

  it("do not count a line that only flew past, nor one that has just come", () => {
    const { look, missing } = watched();
    look("x...");
    look(".x..", 100);
    look("..x.", 100);
    look("...x", 100);
    expect(missing()).toBe(1);
    look(".xxx", 700);
    expect(missing(100)).toBe(1);
    expect(missing(400)).toBeNull();
  });

  it("are none of them while the list is hidden and has no lines", () => {
    const { look, missing } = watched();
    look("");
    expect(missing(60_000)).toBe(0);
    look("xx");
    expect(missing()).toBe(0);
    expect(missing(500)).toBeNull();
    look("");
    expect(missing(500)).toBe(0);
  });

  it("start again when they are wrapped anew", () => {
    const { look, missing } = watched();
    look("xx");
    look("xx..");
    expect(missing()).toBe(0);
    expect(missing(500)).toBe(2);
  });
});
