import { RegistryContext } from "@effect/atom-react";
import type { Computer, StartChoice, TicketHome } from "@t3tools/client-runtime/harness/computers";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { HarnessToolsError } from "@t3tools/contracts/harnessTools";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vite-plus/test";

import { useNewSession } from "./useNewSession";

const CODE = "ABC-160";
const computer = (name: string, connected = true): Computer => ({
  environmentId: EnvironmentId.make(`env-${name}`),
  name,
  connected,
  isOwn: true,
});
const A = computer("Mac A");
const B = computer("Mac B");
const B_OFF = computer("Mac B", false);
const ready = (on: Computer): StartChoice => ({ kind: "ready", computer: on, folder: "/app" });
const NOBODY: TicketHome = { kind: "none" };

type Answer = AtomCommandResult<{ readonly threadId: string }, HarnessToolsError>;

function setup(input: {
  readonly home: TicketHome | null;
  readonly choices: ReadonlyArray<StartChoice>;
  readonly lastUsed?: Computer;
}) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const homeAtom = Atom.make(input.home);
  const choicesAtom = Atom.make<ReadonlyArray<StartChoice>>(input.choices);
  const registry = AtomRegistry.make();
  const requests: object[] = [];
  const opened: object[] = [];
  const answers: ((answer: Answer) => void)[] = [];
  let current: ReturnType<typeof useNewSession>;
  function Probe(props: { readonly code: string; readonly settledCode: string }) {
    current = useNewSession(props, {
      ticketHomeAtom: () => homeAtom,
      startChoicesAtom: () => choicesAtom,
      lastUsed: input.lastUsed?.environmentId ?? null,
      continueSession: (target) => {
        requests.push(target);
        return new Promise((resolve) => answers.push(resolve));
      },
      onStarted: (environmentId, threadId) => opened.push({ environmentId, threadId }),
    });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  const type = (code: string, settledCode = code) =>
    act(() =>
      root.render(
        <RegistryContext value={registry}>
          <Probe code={code} settledCode={settledCode} />
        </RegistryContext>,
      ),
    );
  type(CODE);
  return {
    get now() {
      return current;
    },
    requests,
    opened,
    type,
    act: (work: () => void) => act(work),
    say: (home: TicketHome | null, choices: ReadonlyArray<StartChoice> = input.choices) =>
      act(() => {
        registry.set(homeAtom, home);
        registry.set(choicesAtom, choices);
      }),
    answer: (result: Answer) => act(async () => answers.shift()!(result)),
    [Symbol.dispose]() {
      act(() => root.unmount());
      registry.dispose();
    },
  };
}

const THREAD = ThreadId.make("thread-1");
const on = (target: Computer) => ({ environmentId: target.environmentId, input: { code: CODE } });

it("starts once for two quick taps, on the picked computer, and opens the chat there", async () => {
  using session = setup({ home: NOBODY, choices: [ready(A), ready(B)] });
  // Both could take it and none was used before: the owner picks.
  expect(session.now.start).toBeNull();
  session.act(() => session.now.pick(B.environmentId));
  // Two taps arrive before React draws the first one.
  const tap = session.now.start!;
  session.act(() => {
    tap();
    tap();
  });
  expect(session.requests).toEqual([on(B)]);
  expect(session.now.start).toBeNull();
  await session.answer(AsyncResult.success({ threadId: THREAD }));
  expect(session.opened).toEqual([{ environmentId: B.environmentId, threadId: THREAD }]);
});

it.each([B, B_OFF])("starts nothing when the ticket is open on another computer", (home) => {
  using session = setup({ home: NOBODY, choices: [ready(A)], lastUsed: A });
  expect(session.now.start).not.toBeNull();
  session.say({ kind: "on", computer: home, threadId: THREAD });
  expect(session.now.start).toBeNull();
  expect(session.now.startAnyway).toBeNull();
});

it("starts nothing while the picked computer is not connected, and takes no other one", () => {
  using session = setup({ home: NOBODY, choices: [ready(A), ready(B)], lastUsed: A });
  expect(session.now.chosen).toBe(A.environmentId);
  session.act(() => session.now.pick(B.environmentId));
  session.say({ kind: "unsure", notConnected: [B_OFF] }, [
    ready(A),
    { kind: "notConnected", computer: B_OFF },
  ]);
  expect(session.now.chosen).toBeNull();
  expect(session.now.start).toBeNull();
  expect(session.now.startAnyway).toBeNull();
});

it("needs the second button while a computer that is off may have the ticket", () => {
  using session = setup({
    home: { kind: "unsure", notConnected: [B_OFF] },
    choices: [ready(A), { kind: "notConnected", computer: B_OFF }],
  });
  expect(session.now.start).toBeNull();
  expect(session.now.mayHaveIt).toEqual([B_OFF]);
  session.act(() => session.now.startAnyway!());
  expect(session.requests).toEqual([on(A)]);
});

it("starts nothing before every computer answered, or for a code that is still typed", () => {
  using session = setup({ home: null, choices: [ready(A)] });
  expect(session.now.start).toBeNull();
  session.say(NOBODY);
  expect(session.now.start).not.toBeNull();
  session.type("ABC-1601", CODE);
  expect(session.now.start).toBeNull();
});

it("shows the server's refusal for the code it was about, and lets the owner try again", async () => {
  using session = setup({ home: NOBODY, choices: [ready(A)] });
  session.act(() => session.now.start!());
  await session.answer(
    AsyncResult.failure(
      Cause.fail(
        new HarnessToolsError({
          operation: "continue",
          reason: "unexpected",
          detail: "This computer has no room left.",
        }),
      ),
    ),
  );
  expect(session.now.error).toBe("This computer has no room left.");
  expect(session.opened).toEqual([]);
  expect(session.now.start).not.toBeNull();
  session.type("ABC-161");
  expect(session.now.error).toBeNull();
});

// Closing the session interrupts the request; its chat can take seconds to show up over there.
it("says so when the connection is lost before the answer, and warns about another computer", async () => {
  using session = setup({ home: NOBODY, choices: [ready(A), ready(B)], lastUsed: A });
  session.act(() => session.now.start!());
  await session.answer(AsyncResult.failure(Cause.interrupt()));
  expect(session.now.error).toContain("connection was lost");
  // The same computer opens the chat it started, if it did.
  expect(session.now.start).not.toBeNull();
  session.act(() => session.now.pick(B.environmentId));
  expect(session.now.start).toBeNull();
  expect(session.now.mayHaveIt).toEqual([A]);
  expect(session.now.startAnyway).not.toBeNull();
});
