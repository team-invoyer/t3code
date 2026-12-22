import { describe, expect, it } from "@effect/vitest";

import { ticketPart } from "./harnessTools.ts";

describe("ticketPart", () => {
  it("routes stages as CLAUDE.md does", () => {
    const route = (confirmed: boolean) =>
      Array.from({ length: 13 }, (_, at) => ticketPart(at + 1, confirmed));
    expect(route(true)).toEqual([1, 1, 1, 1, 2, 2, 3, 3, 3, 3, 3, 3, "blocked"]);
    expect(route(false)).toEqual([1, 1, 1, 1, 1, 1, 1, 1, 3, 3, 3, 3, "blocked"]);
  });
});
