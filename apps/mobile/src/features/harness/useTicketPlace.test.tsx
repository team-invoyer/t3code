import { RegistryContext } from "@effect/atom-react";
import type { Computer, TicketHome } from "@t3tools/client-runtime/harness/computers";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vite-plus/test";

import { helperOf, keepLast, useTicketPlace } from "./useTicketPlace";

const computer = (name: string, connected = true): Computer => ({
  environmentId: EnvironmentId.make(name),
  name,
  connected,
  isOwn: true,
});
const A = computer("A");
const B = computer("B");
const THREAD = ThreadId.make("thread-1");
const onB: TicketHome = { kind: "on", computer: B, threadId: THREAD };

function setup(home: TicketHome | null) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const registry = AtomRegistry.make();
  const computersAtom = Atom.make<ReadonlyArray<Computer>>([A, B]);
  const homeAtom = Atom.make(home);
  const lookedFor: string[] = [];
  let current: ReturnType<typeof useTicketPlace>;
  const from = {
    computersAtom,
    ticketHomeAtom: (code: string) => {
      lookedFor.push(code);
      return homeAtom;
    },
  };
  function Probe(props: {
    readonly environmentId: string;
    readonly code: string;
    readonly computersReady: boolean;
  }) {
    current = useTicketPlace(props, { ...from, computersReady: props.computersReady });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  const open = (code: string, environmentId = "A", computersReady = true) => {
    act(() =>
      root.render(
        <RegistryContext value={registry}>
          <Probe environmentId={environmentId} code={code} computersReady={computersReady} />
        </RegistryContext>,
      ),
    );
    return current;
  };
  return {
    open,
    lookedFor,
    say: (next: TicketHome | null, computers: ReadonlyArray<Computer> = [A, B]) => {
      act(() => {
        registry.set(homeAtom, next);
        registry.set(computersAtom, computers);
      });
      return current;
    },
    [Symbol.dispose]() {
      act(() => root.unmount());
      registry.dispose();
    },
  };
}

it("follows the ticket to the computer its chat runs on, and opens it there instead of starting", () => {
  using ticket = setup(onB);
  expect(ticket.open(" abc-160 ")).toEqual({
    kind: "found",
    code: "ABC-160",
    computer: B,
    chat: { environmentId: B.environmentId, threadId: THREAD },
  });
  // The connection is read now, not as it was when the chat was found.
  expect(ticket.say(onB, [A, computer("B", false)])).toMatchObject({
    computer: { name: "B", connected: false },
  });
});

it("stays with the computer that listed it while no chat is known", () => {
  using ticket = setup({ kind: "none" });
  expect(ticket.open("ABC-160")).toMatchObject({ kind: "found", computer: A, chat: null });
  expect(ticket.say({ kind: "unsure", notConnected: [B] })).toMatchObject({
    computer: A,
    chat: null,
  });
});

it("names no place before the computers have answered", () => {
  using ticket = setup(null);
  expect(ticket.open("ABC-160")).toEqual({ kind: "asking" });
  expect(ticket.open("ABC-160", "A", false)).toEqual({ kind: "asking" });
});

it("asks nothing for a link with any other text or with a computer it does not know", () => {
  using ticket = setup(onB);
  expect(ticket.open("ABC-160<script>")).toEqual({ kind: "notACode" });
  expect(ticket.open("ABC-160", "elsewhere")).toEqual({ kind: "unknownComputer" });
  expect(ticket.lookedFor).toEqual([]);
});

it("keeps the last place while the computers are asked again", () => {
  const registry = AtomRegistry.make();
  const homeAtom = Atom.make<TicketHome | null>(null);
  const kept = keepLast(homeAtom);
  registry.mount(kept);
  expect(registry.get(kept)).toBeNull();
  registry.set(homeAtom, onB);
  registry.set(homeAtom, null);
  expect(registry.get(kept)).toBe(onB);
  registry.set(homeAtom, { kind: "none" });
  expect(registry.get(kept)).toEqual({ kind: "none" });
});

it("lets only another computer of the owner's read a ticket while its own is off", () => {
  const off = computer("Off", false);
  const theirs = { ...computer("Theirs"), isOwn: false };
  const unknown = { ...computer("New"), isOwn: null };
  expect(helperOf(off, [off, theirs, unknown])).toBeUndefined();
  expect(helperOf(off, [off, theirs, unknown, A])).toBe(A);
  expect(helperOf(B, [A, B])).toBeUndefined();
});
