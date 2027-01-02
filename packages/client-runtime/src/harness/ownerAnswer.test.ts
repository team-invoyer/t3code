import { HARNESS_TESTS_WS_METHODS } from "@t3tools/contracts/harnessTests";
import { HARNESS_TOOLS_WS_METHODS } from "@t3tools/contracts/harnessTools";
import { HARNESS_UNIT_WS_METHODS } from "@t3tools/contracts/harnessUnits";
import { HARNESS_WAITING_WS_METHODS } from "@t3tools/contracts/harnessWaiting";
import { TICKET_WS_METHODS } from "@t3tools/contracts/tickets";
import { describe, expect, it } from "vite-plus/test";

import { ownerAnswer } from "./ownerAnswer.ts";

describe("ownerAnswer", () => {
  it("turns what is only read and leaves what goes back as it was asked", () => {
    const units = {
      ticket: "ABC-160",
      units: [
        {
          id: "smoke",
          title: "Smoke test the cart",
          branch: "fix/ABC-160-smoke",
          column: "parked",
          note: "Parked: which smoke run?",
          parked: ["Which smoke run counts?"],
        },
      ],
    };
    expect(ownerAnswer(HARNESS_UNIT_WS_METHODS.ticket, units)).toEqual({
      ticket: "ABC-160",
      units: [
        {
          ...units.units[0],
          title: "Test the cart",
          note: "Parked: which test run?",
        },
      ],
    });
  });

  it("reaches a ticket's handoff, not its parked questions", () => {
    const answer = ownerAnswer(TICKET_WS_METHODS.ticketsGet, {
      title: "Cart",
      handoff: {
        blocks: [{ kind: "paragraph", text: "Smoke: NOT RUN" }],
        deviations: ["Smoke test skipped"],
        parked: ["Smoke test on the phone too?"],
        nextAction: null,
      },
    });
    expect(answer.handoff).toEqual({
      blocks: [{ kind: "paragraph", text: "Test: NOT RUN" }],
      deviations: ["Test skipped"],
      parked: ["Smoke test on the phone too?"],
      nextAction: null,
    });
  });

  it("keeps a client's words in a ticket's title, also beside an agent's in the same answer", () => {
    const title = "Smoke test the smoke detector";
    const ticket = { title, blockedReason: "Smoke NOT RUN" };
    const turned = { title, blockedReason: "Test NOT RUN" };
    expect(ownerAnswer(TICKET_WS_METHODS.ticketsToday, [ticket])).toEqual([turned]);
    expect(ownerAnswer(TICKET_WS_METHODS.ticketsGet, ticket)).toEqual(turned);
    for (const [method, answer] of [
      [HARNESS_TOOLS_WS_METHODS.sessionPreview, { title }],
      [HARNESS_TOOLS_WS_METHODS.queueRows, [{ title }]],
      [HARNESS_TOOLS_WS_METHODS.queueRuns, [{ title }]],
      [HARNESS_WAITING_WS_METHODS.items, [{ title: `Stuck: ${title}` }]],
      [HARNESS_TESTS_WS_METHODS.get, { record: { title } }],
    ] as const) {
      expect(ownerAnswer(method, answer), method).toEqual(answer);
    }
  });

  it("leaves every other answer alone", () => {
    const answer = { title: "Smoke test" };
    expect(ownerAnswer("git.log", answer)).toBe(answer);
  });
});
