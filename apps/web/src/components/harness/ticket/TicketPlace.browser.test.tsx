import { RegistryContext } from "@effect/atom-react";
import type { TicketHome } from "@t3tools/client-runtime/harness/computers";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { HarnessTicketUnits } from "@t3tools/contracts/harnessUnits";
import type { TicketDetail } from "@t3tools/contracts/tickets";
import * as Effect from "effect/Effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { knownComputers, MAC_A, MAC_B } from "../../../../test/computers";
import { render } from "../../../../test/render";
import { HarnessSourceProvider } from "../tools/harnessSource";
import { mockHarnessSource } from "../../../../test/harnessSource";
import { TicketDetailPage } from "./TicketDetailPage";
import {
  ticketAnswerParked,
  ticketCommentsQuery,
  ticketDetailQuery,
  ticketPostComment,
  ticketUnitsQuery,
} from "./ticketDetailData";

const CODE = "ABC-160";
const detail = (title: string): TicketDetail => ({
  code: CODE,
  title,
  stage: 6,
  stageLabel: "In development",
  blockedReason: null,
  status: null,
  project: null,
  parentCode: null,
  gameplan: null,
  scope: null,
  acceptanceCriteria: null,
  testQaPlan: null,
  flowchart: null,
  estimatedHours: null,
  loggedHours: null,
  handoff: { blocks: [], parked: [], deviations: [], nextAction: null },
});
const units = (question: string): HarnessTicketUnits => ({
  ticket: CODE,
  coordinatorThreadId: "chat",
  units: [
    { id: "u1", title: "Unit 1", branch: null, column: "parked", note: "", parked: [question] },
  ],
});

/** The ticket's page with two computers known; each one tells the same ticket in its own words. */
function setup(home: TicketHome | null, phaseB: "connected" | "backoff") {
  const input = { code: CODE };
  const comments = AsyncResult.success({ comments: [], nextPage: null, total: 0 });
  const registry = knownComputers({ a: "connected", b: phaseB }, [
    [
      ticketDetailQuery({ environmentId: MAC_A, input }),
      AsyncResult.success(detail("As Mac A reads it")),
    ],
    [
      ticketDetailQuery({ environmentId: MAC_B, input }),
      AsyncResult.success(detail("As Mac B read it")),
    ],
    [ticketCommentsQuery({ environmentId: MAC_A, input }), comments],
    [ticketCommentsQuery({ environmentId: MAC_B, input }), comments],
    [
      ticketUnitsQuery({ environmentId: MAC_A, input: { ticket: CODE } }),
      AsyncResult.success({ ticket: CODE, coordinatorThreadId: null, units: [] }),
    ],
    [
      ticketUnitsQuery({ environmentId: MAC_B, input: { ticket: CODE } }),
      AsyncResult.success(units("Which tax rate?")),
    ],
  ]);
  const homeAtom = Atom.make(home);
  return (
    <RegistryContext value={registry}>
      <HarnessSourceProvider source={{ ...mockHarnessSource, ticketHomeAtom: () => homeAtom }}>
        <TicketDetailPage code={CODE} />
      </HarnessSourceProvider>
    </RegistryContext>
  );
}
const onMacB = (connected: boolean): TicketHome => ({
  kind: "on",
  computer: { environmentId: MAC_B, name: "Mac B", connected, isOwn: true },
  threadId: "chat" as ThreadId,
});
const post = page.getByRole("button", { name: "Post", exact: true });
const comment = page.getByRole("textbox", { name: "Comment to the client" });
const answer = page.getByRole("textbox", { name: "Your answer" });
const send = page.getByRole("button", { name: "Answer · send" });

describe("a ticket's page with several computers", () => {
  it("works with the computer the ticket runs on", async () => {
    using posted = vi
      .spyOn(ticketPostComment, "run")
      .mockReturnValue(Effect.succeed({ outcome: "confirmed", message: "", code: CODE }) as never);
    using answered = vi
      .spyOn(ticketAnswerParked, "run")
      .mockReturnValue(Effect.succeed({ coordinatorThreadId: "chat" }) as never);
    await using _screen = await render(setup(onMacB(true), "connected"));
    await expect.element(page.getByText("As Mac B read it").first()).toBeVisible();
    await userEvent.fill(answer, "21 %");
    await userEvent.click(send);
    await vi.waitFor(() =>
      expect(answered.mock.calls.map(([, target]) => target.environmentId)).toEqual([MAC_B]),
    );
    await userEvent.fill(comment, "It is on staging.");
    await userEvent.click(post);
    await vi.waitFor(() =>
      expect(posted.mock.calls.map(([, target]) => target.environmentId)).toEqual([MAC_B]),
    );
  });

  it("an answer that arrived is sent, also when the page can't tell its chat", async () => {
    using _answered = vi
      .spyOn(ticketAnswerParked, "run")
      .mockReturnValue(Effect.succeed({ coordinatorThreadId: "" }) as never);
    await using _screen = await render(setup(onMacB(true), "connected"));
    await userEvent.fill(answer, "21 %");
    await userEvent.click(send);
    await expect.element(page.getByText("Answers sent ✓")).toBeVisible();
  });

  it("shows what is known and writes nothing while that computer is off", async () => {
    await using _screen = await render(setup(onMacB(false), "backoff"));
    // Invoyer is read through the computer that is there; the units are what Mac B told last.
    await expect.element(page.getByText("As Mac A reads it").first()).toBeVisible();
    await expect.element(page.getByText("Which tax rate?")).toBeVisible();
    await expect
      .element(page.getByRole("status").getByText("Last seen on Mac B, which is not connected."))
      .toBeVisible();
    await userEvent.fill(comment, "It is on staging.");
    await expect.element(post).toBeDisabled();
    await expect.element(answer).toBeDisabled();
    await expect.element(send).toBeDisabled();
    await expect.element(page.getByRole("button", { name: `Open on Mac B ${CODE}` })).toBeEnabled();
  });

  it("writes nothing before every computer said whether it has the ticket", async () => {
    await using screen = await render(setup(null, "connected"));
    await expect.element(page.getByText("As Mac A reads it").first()).toBeVisible();
    expect(screen.container.querySelector("[data-harness-ticket-away]")).toBeNull();
    await expect.element(comment).toBeDisabled();
    await expect.element(post).toBeDisabled();
  });

  it("keeps a comment for the computer it was written for", async () => {
    await using first = await render(setup({ kind: "none" }, "connected"));
    await userEvent.fill(comment, "Only for this account.");
    await first[Symbol.asyncDispose]();
    await using _second = await render(setup(onMacB(true), "connected"));
    await expect.element(page.getByText("As Mac B read it").first()).toBeVisible();
    await expect.element(comment).toHaveValue("");
  });

  it("a ticket without a chat writes through the computer that reads it", async () => {
    using posted = vi
      .spyOn(ticketPostComment, "run")
      .mockReturnValue(Effect.succeed({ outcome: "confirmed", message: "", code: CODE }) as never);
    await using _screen = await render(setup({ kind: "none" }, "connected"));
    await userEvent.fill(comment, "It is on staging.");
    await userEvent.click(post);
    await vi.waitFor(() =>
      expect(posted.mock.calls.map(([, target]) => target.environmentId)).toEqual([MAC_A]),
    );
  });
});
