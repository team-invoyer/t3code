import * as NodeModule from "node:module";
import { describe, expect, it } from "vite-plus/test";

import { testLinking, testPath, testShown } from "./testRoute";

const { getStateFromPath } = NodeModule.createRequire(
  NodeModule.createRequire(import.meta.url).resolve("@react-navigation/native/package.json"),
)("@react-navigation/core") as Pick<typeof import("@react-navigation/native"), "getStateFromPath">;

describe("a widget's link to a test", () => {
  const opened = (path: string) =>
    getStateFromPath(path, { screens: { HarnessTest: testLinking } })?.routes[0]?.params;

  it("names the ticket, its computer and the chat to show instead", () => {
    const test = { environmentId: "env/1", ticket: "ABC-160-2", threadId: "a chat?" };
    expect(opened(testPath(test))).toEqual(test);
    const { threadId: _, ...withoutChat } = test;
    expect(opened(testPath(withoutChat))).toEqual(withoutChat);
  });

  it.each(["Call%20this%20number", "..%2FABC-160", "ABC"])(
    "never puts words of its own on the page: %s",
    (ticket) => {
      expect(opened(`tests/env/${ticket}`)).toMatchObject({ ticket: "" });
    },
  );
});

describe("what the page of a test shows", () => {
  const state = (rest: Partial<Parameters<typeof testShown>[0]> = {}) =>
    testShown({ found: false, connected: true, read: true, old: false, ...rest });

  it("is the test for as long as one is known, also of a computer that went away", () => {
    expect(state({ found: true })).toBe("test");
    expect(state({ found: true, connected: false, old: true })).toBe("test");
  });

  it("is nothing only when its computer says so now", () => {
    expect(state()).toBe("none");
    expect(state({ read: false })).toBe("reading");
    // It was not there before the connection was lost.
    expect(state({ old: true })).toBe("reading");
    expect(state({ connected: false })).toBe("away");
    // An app that just started knows no computer yet.
    expect(state({ connected: undefined, read: false })).toBe("unknown");
  });
});
