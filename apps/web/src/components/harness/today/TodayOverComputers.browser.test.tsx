import { RegistryContext } from "@effect/atom-react";
import type { TicketHome } from "@t3tools/client-runtime/harness/computers";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { TicketSummary } from "@t3tools/contracts/tickets";
import * as Atom from "effect/reactivity/Atom";
import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { makeThreadFixture } from "~/test-fixtures";

import { chatStep } from "../../../../test/chatSteps";
import { knownComputers, MAC_A, MAC_B } from "../../../../test/computers";
import { render } from "../../../../test/render";
import { HarnessSourceProvider } from "../tools/harnessSource";
import { mockHarnessSource } from "../../../../test/harnessSource";
import { TodayView, type TodayViewProps } from "./TodayView";

const ticket = (code: string): TicketSummary => ({
  code,
  title: `Title of ${code}`,
  stage: 6,
  stageLabel: null,
  blockedReason: null,
  project: null,
  severityLabel: null,
  dailyStatusLabel: null,
  finished: false,
});
const macB = { environmentId: MAC_B, name: "Mac B", connected: false, isOwn: true };
const HOMES: Record<string, TicketHome | null> = {
  "ABC-1": { kind: "on", computer: macB, threadId: ThreadId.make("chat") },
  "ABC-2": { kind: "unsure", notConnected: [macB] },
  "ABC-3": null,
  "ABC-4": { kind: "none" },
};

const homes = Atom.family((code: string) => Atom.make(HOMES[code] ?? null));
const source = { ...mockHarnessSource, ticketHomeAtom: homes };

function today(props: Pick<TodayViewProps, "chats">) {
  return (
    <HarnessSourceProvider source={source}>
      <TodayView
        dayLabel="Tuesday"
        answer="told"
        steps={new Map()}
        sessions={[]}
        tickets={Object.keys(HOMES).map(ticket)}
        ticketsFailure={null}
        onRetryTickets={() => {}}
        {...props}
      />
    </HarnessSourceProvider>
  );
}

it("keeps asking where a ticket runs while other chats start and stop to wait", async () => {
  const registry = knownComputers({ a: "connected", b: "connected" });
  const waiting = [
    {
      shell: makeThreadFixture({ id: ThreadId.make("other"), environmentId: MAC_A }),
      chat: chatStep("other", {
        kind: "request",
        request: "questions",
        questions: 1,
        signoff: null,
      }),
    },
  ];
  const shown = (chats: TodayViewProps["chats"]) => (
    <RegistryContext value={registry}>{today({ chats })}</RegistryContext>
  );
  await using screen = await render(shown(waiting));
  await userEvent.click(page.getByRole("button", { name: "Start ABC-4", exact: true }));
  const dialog = page.getByRole("dialog", { name: "Where should ABC-4 run?" });
  await expect.element(dialog).toBeVisible();
  for (const chats of [[], waiting]) {
    await screen.rerender(shown(chats));
    expect(
      page.getByText(chats.length === 0 ? "Nothing waits on you" : "1 chat waits on you").elements()
        .length,
    ).toBe(1);
    expect(dialog.elements()).toHaveLength(1);
  }
});
