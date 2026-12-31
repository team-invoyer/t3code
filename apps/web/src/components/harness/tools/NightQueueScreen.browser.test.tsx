import { RegistryContext } from "@effect/atom-react";
import type { TicketHome } from "@t3tools/client-runtime/harness/computers";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { HarnessQueueRow } from "@t3tools/contracts/harnessTools";
import * as Atom from "effect/reactivity/Atom";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { knownComputers, MAC_B } from "../../../../test/computers";
import { render } from "../../../../test/render";
import { HarnessSourceProvider } from "./harnessSource";
import { mockHarnessSource } from "../../../../test/harnessSource";
import { NightQueueScreen } from "./NightQueueScreen";

const row = (code: string): HarnessQueueRow => ({
  code,
  title: `Title of ${code}`,
  project: "Shop",
  stage: 6,
  folder: "~/Code/shop",
  queueable: true,
  reason: "Ready",
});
const macB = { environmentId: MAC_B, name: "Mac B", connected: true, isOwn: true };
const OPEN: TicketHome = { kind: "on", computer: macB, threadId: "chat-b" as ThreadId };

it("never queues a ticket that is open on another computer", async () => {
  const homes = Atom.make<ReadonlyMap<string, TicketHome | null>>(
    new Map<string, TicketHome | null>([
      ["ABC-1", OPEN],
      ["ABC-2", { kind: "none" }],
      ["ABC-3", { kind: "unsure", notConnected: [{ ...macB, connected: false }] }],
      ["ABC-4", null],
    ]),
  );
  const queueStart = vi.fn(mockHarnessSource.queueStart);
  const openSession = vi.fn();
  const source = {
    ...mockHarnessSource,
    queueRows: async () => ["ABC-1", "ABC-2", "ABC-3", "ABC-4"].map(row),
    queueRuns: async () => [],
    queueStart,
    openSession,
    ticketHomesAtom: () => homes,
  };
  const registry = knownComputers({ a: "connected", b: "connected" });
  await using _screen = await render(
    <RegistryContext value={registry}>
      <HarnessSourceProvider source={source}>
        <NightQueueScreen />
      </HarnessSourceProvider>
    </RegistryContext>,
  );
  const box = (code: string) => page.getByRole("checkbox", { name: `Queue ${code}` });
  await userEvent.click(box("ABC-2"));
  await userEvent.click(box("ABC-3"));
  await expect
    .element(page.getByText("Mac B is not connected and may already have this ticket."))
    .toBeVisible();
  expect(box("ABC-1").query()).toBeNull();
  // Its answer is still on the way.
  expect(box("ABC-4").query()).toBeNull();
  await userEvent.click(page.getByRole("button", { name: "Open on Mac B ABC-1" }));
  expect(openSession.mock.calls).toEqual([["chat-b", MAC_B]]);

  // Opened over there after the tick.
  registry.set(homes, new Map([...registry.get(homes), ["ABC-2", OPEN]]));
  await userEvent.click(page.getByRole("button", { name: "Start 1 ticket" }));
  expect(queueStart.mock.calls.map(([, codes]) => codes)).toEqual([["ABC-3"]]);
});
