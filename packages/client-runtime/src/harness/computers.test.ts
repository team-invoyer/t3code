import { describe, expect, it } from "@effect/vitest";
import { type AuthSessionState, EnvironmentAuthorizationError } from "@t3tools/contracts/auth";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { LIVE_STEP_THREAD } from "@t3tools/contracts/harnessSessions";
import {
  HARNESS_TOOLS_WS_METHODS,
  HarnessToolsError,
  type HarnessSessionPreview,
  type HarnessTicketCoordinator,
} from "@t3tools/contracts/harnessTools";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { EnvironmentScopeRequiredError } from "@t3tools/contracts/environmentConnectHttp";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { AVAILABLE_CONNECTION_STATE } from "../connection/model.ts";
import { EnvironmentRegistry } from "../connection/registry.ts";
import { EnvironmentSupervisor } from "../connection/supervisor.ts";
import type { RpcSession } from "../rpc/session.ts";
import type { EnvironmentThreadShell } from "../state/models.ts";
import type { WorkspaceEnvironment } from "../state/workspace.ts";
import { presentThreadShell } from "../state/models.ts";
import { v2ThreadShell } from "../state/orchestrationV2TestFixtures.ts";
import {
  awayComputers,
  createComputerAtoms,
  createUnreadRightsAtom,
  isOwnComputer,
  lastAnswer,
  listedComputerIds,
  ownComputerIds,
  presetChoice,
  startChoices,
  startPlan,
  ticketHome,
  type Computer,
  type OpenTickets,
  type StartChoice,
  type TicketHome,
  unreadComputers,
} from "./computers.ts";
import { createTicketSessionsAtom, ticketTitleIn } from "./ticketCode.ts";

const CODE = "ABC-160";
const computer = (name: string, connected = true, isOwn: Computer["isOwn"] = true): Computer => ({
  environmentId: EnvironmentId.make(`env-${name}`),
  name,
  connected,
  isOwn,
});
const A = computer("Mac A");
const B = computer("Mac B");
const B_OFF = computer("Mac B", false);

const chat = (
  on: Computer,
  id: string,
  overrides: Partial<OrchestrationV2ThreadShell> = {},
  key = CODE,
) =>
  presentThreadShell(on.environmentId, {
    ...v2ThreadShell,
    id: ThreadId.make(id),
    issues: [
      {
        tracker: "invoyer",
        scope: "",
        key,
        title: "A ticket",
        url: "https://tickets.example.test/1",
      },
    ] as unknown as NonNullable<OrchestrationV2ThreadShell["issues"]>,
    ...overrides,
  });

/** Every connected computer answered, and knows of no open ticket. */
const answered = (...computers: ReadonlyArray<Computer>): OpenTickets =>
  new Map(computers.map(({ environmentId }) => [environmentId, []]));

describe("unreadComputers", () => {
  const read = AsyncResult.success([]);
  const refused = AsyncResult.failure(Cause.fail(new Error("The file is broken.")));
  const names = (
    computers: ReadonlyArray<Computer>,
    ...answers: ReadonlyArray<ReadonlyArray<AsyncResult.AsyncResult<unknown, unknown>>>
  ) =>
    unreadComputers(
      computers,
      (id) => answers[computers.findIndex(({ environmentId }) => environmentId === id)]!,
    ).map(({ name }) => name);

  it("names each computer that is there and can't tell one of its lists", () => {
    expect(names([A, B], [read, read], [read, refused])).toEqual(["Mac B"]);
  });

  it("does not name one that is off: the screen says that already", () => {
    expect(names([A, B_OFF], [read], [refused])).toEqual([]);
  });

  it("does not name one that is asked again, or whose answer a lost connection cut off", () => {
    expect(
      names(
        [A, B, computer("Mac C")],
        [AsyncResult.waiting(refused)],
        [AsyncResult.failure(Cause.interrupt())],
        [AsyncResult.initial(true)],
      ),
    ).toEqual([]);
  });
});

const sessionWith = (scopes: ReadonlyArray<string>) =>
  AsyncResult.success({ authenticated: true, scopes } as unknown as AuthSessionState);

describe("rights that can't be read", () => {
  const id = EnvironmentId.make("mac-b");
  const watched = () => {
    const session = Atom.make<AsyncResult.AsyncResult<AuthSessionState, unknown>>(
      AsyncResult.initial(true),
    );
    const connected = Atom.make(true);
    const registry = AtomRegistry.make();
    const unread = createUnreadRightsAtom({
      connectedAtom: () => connected,
      sessionStateAtom: () => session,
    })(id);
    registry.mount(unread);
    const says = (result: AsyncResult.AsyncResult<AuthSessionState, unknown>) => {
      registry.set(session, result);
      return registry.get(unread);
    };
    const fails = () => says(AsyncResult.failure(Cause.fail(new Error("no answer"))));
    const asksAgain = () => says(AsyncResult.waiting(registry.get(session)));
    return { connected, registry, unread, says, fails, asksAgain };
  };

  it("hold nobody up once they were asked for again, until they are read", () => {
    const { asksAgain, fails, says } = watched();
    expect(fails()).toBe(false);
    expect(asksAgain()).toBe(false);
    expect(fails()).toBe(true);
    expect(asksAgain()).toBe(true);
    expect(says(sessionWith(["access:write"]))).toBe(false);
    expect(fails()).toBe(false);
  });

  it("are asked for anew with the next connection", () => {
    const { connected, fails, registry, unread } = watched();
    fails();
    expect(fails()).toBe(true);
    registry.set(connected, false);
    expect(registry.get(unread)).toBe(false);
    registry.set(connected, true);
    expect(registry.get(unread)).toBe(false);
    expect(fails()).toBe(false);
    expect(fails()).toBe(true);
  });

  it("say nothing when the connection cut the reading off", () => {
    const { says } = watched();
    const cut = () => says(AsyncResult.failure(Cause.interrupt()));
    cut();
    cut();
    expect(cut()).toBe(false);
  });
});

describe("isOwnComputer", () => {
  it("goes by the rights this device has there, and by nothing before they are known", () => {
    expect(isOwnComputer(sessionWith(["orchestration:read", "access:write"]))).toBe(true);
    expect(isOwnComputer(sessionWith(["orchestration:read", "orchestration:operate"]))).toBe(false);
    expect(isOwnComputer(AsyncResult.initial())).toBeNull();
    expect(isOwnComputer(AsyncResult.failure(Cause.fail(new Error("offline"))))).toBeNull();
  });

  it("keeps what was read while the next reading does not work, but not once it is refused", () => {
    const after = (error: Error, before: AsyncResult.AsyncResult<AuthSessionState, Error>) =>
      isOwnComputer(
        AsyncResult.failureWithPrevious(Cause.fail(error), { previous: Option.some(before) }),
      );
    const offline = new Error("offline");
    const refused = new EnvironmentScopeRequiredError({
      code: "insufficient_scope",
      requiredScope: "access:write",
      traceId: "trace",
    } as never);
    expect(after(offline, sessionWith(["access:write"]))).toBe(true);
    expect(after(offline, sessionWith(["orchestration:read"]))).toBe(false);
    expect(after(refused, sessionWith(["access:write"]))).toBe(false);
  });
});

describe("ticketTitleIn", () => {
  const link = (title: string) => [{ tracker: "invoyer", key: CODE, title }] as never;
  const named = (title: string, own = "") => chat(A, "a", { title: own, issues: link(title) });

  it("is the ticket's name, from its chat where the link has only the code", () => {
    expect(ticketTitleIn([named(`${CODE}: Filter by colour`)], CODE)).toBe("Filter by colour");
    expect(ticketTitleIn([named(CODE, `${CODE} Filter by size`)], CODE)).toBe("Filter by size");
    // What an agent called the chat is no name of the ticket.
    expect(ticketTitleIn([named(CODE, "Looking into it")], CODE)).toBeNull();
    expect(ticketTitleIn([named("Filter by colour")], "ABC-1")).toBeNull();
  });

  it("is looked up among the sessions of that ticket on that computer", () => {
    const registry = AtomRegistry.make();
    const shells = [chat(A, "a"), chat(A, "a2"), chat(B, "b"), chat(A, "other", {}, "ABC-1")];
    const sessions = createTicketSessionsAtom(Atom.make(shells));
    const idsOf = (on: Computer, code: string | null) =>
      registry.get(sessions(on.environmentId, code)).map(({ id }) => id);
    expect(idsOf(A, CODE)).toEqual(["a", "a2"]);
    expect(idsOf(B, CODE)).toEqual(["b"]);
    expect(idsOf(B, "ABC-1")).toEqual([]);
    expect(idsOf(A, null)).toEqual([]);
  });
});

describe("ticketHome", () => {
  it.each([
    ["A", [chat(A, "a")], A, "a"],
    ["B", [chat(B, "b")], B, "b"],
    [
      "both, the newest wins",
      [
        chat(A, "a", { createdAt: DateTime.makeUnsafe("2026-12-29T10:00:00.000Z") }),
        chat(B, "b", { createdAt: DateTime.makeUnsafe("2026-12-29T11:00:00.000Z") }),
        chat(A, "a-old", { createdAt: DateTime.makeUnsafe("2026-12-29T09:00:00.000Z") }),
      ],
      B,
      "b",
    ],
  ] as const)("finds the ticket on %s", (_, shells, home, threadId) => {
    expect(ticketHome(CODE, shells, [A, B], answered(A, B))).toEqual({
      kind: "on",
      computer: home,
      threadId,
    });
  });

  it.each([
    ["an archived chat", chat(A, "a", { archivedAt: DateTime.makeUnsafe("2026-12-29T10:00:00Z") })],
    [
      "a sub-session",
      chat(A, "a", {
        lineage: {
          rootThreadId: ThreadId.make("root"),
          parentThreadId: ThreadId.make("root"),
          relationshipToParent: "subagent",
        },
      }),
    ],
    [
      "a fork",
      chat(A, "a", {
        lineage: {
          rootThreadId: ThreadId.make("root"),
          parentThreadId: ThreadId.make("root"),
          relationshipToParent: "fork",
        },
      }),
    ],
    [
      "a live step's chat",
      chat(A, "a", {
        lineage: {
          rootThreadId: ThreadId.make(`${LIVE_STEP_THREAD}1`),
          parentThreadId: null,
          relationshipToParent: null,
        },
      }),
    ],
    ["another ticket's chat", chat(A, "a", {}, "ABC-1600")],
  ])("does not take %s for the ticket's chat", (_, shell) => {
    expect(ticketHome(CODE, [shell], [A, B], answered(A, B))).toEqual({ kind: "none" });
  });

  it("finds a remembered chat on a computer that is not connected", () => {
    expect(ticketHome(CODE, [chat(B_OFF, "b")], [A, B_OFF], answered(A))).toEqual({
      kind: "on",
      computer: B_OFF,
      threadId: "b",
    });
  });

  it.each([
    ["is remembered without the ticket", [chat(B_OFF, "b", {}, "ABC-1")]],
    ["was never seen", []],
  ])("is unsure when a computer that is not connected %s", (_, shells) => {
    expect(ticketHome(CODE, shells, [A, B_OFF], answered(A))).toEqual({
      kind: "unsure",
      notConnected: [B_OFF],
    });
  });

  it("knows that nobody has it only when every computer is connected", () => {
    expect(ticketHome(CODE, [], [A, B], answered(A, B))).toEqual({ kind: "none" });
  });

  // Servers leave older settled chats out of the list they send.
  it("finds an open chat that its computer left out of the list", () => {
    const open: OpenTickets = new Map([
      [A.environmentId, []],
      [B.environmentId, [{ code: CODE, threadId: "b" }]],
    ]);
    expect(ticketHome(CODE, [], [A, B], open)).toEqual({
      kind: "on",
      computer: B,
      threadId: "b",
    });
  });

  it("is unsure while a connected computer has not said which tickets are open", () => {
    expect(ticketHome(CODE, [], [A, B], answered(A))).toEqual({
      kind: "unsure",
      notConnected: [B],
    });
  });

  it("does not take an old answer of a computer that went away for a no", () => {
    expect(ticketHome(CODE, [], [A, B_OFF], answered(A, B))).toEqual({
      kind: "unsure",
      notConnected: [B_OFF],
    });
  });
});

describe("awayComputers", () => {
  const environment = (id: string, connectionState: string, isExpectedOffline = false) =>
    ({
      environmentId: EnvironmentId.make(id),
      isEnabled: true,
      connectionState,
      isExpectedOffline,
    }) as WorkspaceEnvironment;

  it("still waits for a first connection, but not for a computer that is often off", () => {
    const connecting = environment("connecting", "connecting");
    const often = environment("often-off", "connecting", true);
    expect(
      awayComputers([
        environment("connected", "connected"),
        connecting,
        often,
        environment("failed", "reconnecting"),
        environment("offline", "offline"),
      ]),
    ).toEqual(new Set(["often-off", "failed", "offline"]));
    // Alone, even that one is waited for: there is nobody else to ask.
    expect(awayComputers([often])).toEqual(new Set());
  });
});

const ready = (on: Computer): Extract<StartChoice, { kind: "ready" }> => ({
  kind: "ready",
  computer: on,
  folder: "/projects/app",
});

describe("presetChoice", () => {
  it.each([
    ["the last used one when it is ready", [ready(A), ready(B)], B, ready(B)],
    [
      "the only ready one when the last used one is not",
      [ready(A), { kind: "notConnected", computer: B_OFF }],
      B_OFF,
      ready(A),
    ],
    [
      "the only ready one when none was used",
      [{ kind: "noFolder", computer: A }, ready(B)],
      null,
      ready(B),
    ],
    ["none of several when none was used", [ready(A), ready(B)], null, null],
    ["none when none is ready", [{ kind: "noFolder", computer: A }], A, null],
  ] as const)("takes %s", (_, choices, lastUsed, expected) => {
    expect(presetChoice(choices, lastUsed?.environmentId ?? null)).toEqual(expected);
  });
});

describe("startPlan", () => {
  const NONE: TicketHome = { kind: "none" };
  const unsure = (...notConnected: ReadonlyArray<Computer>): TicketHome => ({
    kind: "unsure",
    notConnected,
  });
  const plan = (state: Partial<Parameters<typeof startPlan>[0]>) =>
    startPlan({
      home: NONE,
      choices: [ready(A), ready(B)],
      picked: null,
      lastUsed: null,
      unanswered: null,
      ...state,
    });
  const off = { kind: "notConnected", computer: B_OFF } as const;

  it("starts on the preset computer, else on the one the owner picks", () => {
    expect(plan({})).toEqual({ on: null, mayHaveIt: [], may: null });
    expect(plan({ lastUsed: B.environmentId })).toEqual({ on: B, mayHaveIt: [], may: "start" });
    expect(plan({ lastUsed: B.environmentId, picked: A.environmentId }).on).toEqual(A);
    // A picked computer is never swapped for another one, not even when it goes away.
    expect(plan({ picked: B.environmentId, choices: [ready(A), off] })).toMatchObject({
      on: null,
      may: null,
    });
  });

  it("starts nothing before every computer was asked, or while the ticket is open", () => {
    expect(plan({ home: null, lastUsed: A.environmentId }).may).toBeNull();
    expect(plan({ choices: null, lastUsed: A.environmentId }).may).toBeNull();
    const home: TicketHome = { kind: "on", computer: B, threadId: ThreadId.make("b") };
    expect(plan({ home, lastUsed: A.environmentId }).may).toBeNull();
  });

  it("needs the owner's word while another computer may have the ticket", () => {
    expect(plan({ home: unsure(B_OFF), choices: [ready(A), off] })).toEqual({
      on: A,
      mayHaveIt: [B_OFF],
      may: "anyway",
    });
    // The computer it starts on opens the chat it has.
    expect(plan({ home: unsure(A), lastUsed: A.environmentId }).may).toBe("start");
    // Nothing can start, so there is nothing to warn about.
    expect(plan({ home: unsure(B_OFF), choices: [off] })).toEqual({
      on: null,
      mayHaveIt: [],
      may: null,
    });
  });

  it("counts a start without an answer as maybe at work over there", () => {
    const after = { unanswered: B, picked: A.environmentId };
    expect(plan(after)).toEqual({ on: A, mayHaveIt: [B], may: "anyway" });
    // Since then it went away: the newest word about it counts.
    expect(plan({ ...after, home: unsure(B_OFF) }).mayHaveIt).toEqual([B_OFF]);
    expect(plan({ unanswered: B, picked: B.environmentId }).may).toBe("start");
  });
});

describe("startChoices", () => {
  const preview = (folder: string | null): HarnessSessionPreview => ({
    code: CODE,
    title: "A ticket",
    stage: 6,
    stageLabel: null,
    blockedReason: null,
    project: null,
    folder,
  });

  it.effect("asks each connected computer, and a refusal does not hide the others", () =>
    Effect.gen(function* () {
      const C = computer("Mac C");
      const D = computer("Mac D");
      const E = computer("Mac E");
      const asked: string[] = [];
      const choices = yield* startChoices([A, B_OFF, C, B, D, E], (environmentId) => {
        asked.push(environmentId);
        if (environmentId === A.environmentId) {
          return Effect.fail(
            new HarnessToolsError({
              operation: "preview",
              reason: "not-found",
              detail: "ABC-160: no such task in Invoyer.",
            }),
          );
        }
        if (environmentId === D.environmentId) return Effect.die("The server broke.");
        if (environmentId === E.environmentId) {
          return Effect.succeed({ ...preview("/projects/app"), cannotStart: "No rules there." });
        }
        return Effect.succeed(preview(environmentId === C.environmentId ? null : "/projects/app"));
      });
      expect(choices).toEqual([
        { kind: "failed", computer: A, detail: "ABC-160: no such task in Invoyer." },
        { kind: "notConnected", computer: B_OFF },
        { kind: "noFolder", computer: C },
        ready(B),
        { kind: "failed", computer: D, detail: "The server broke." },
        { kind: "failed", computer: E, detail: "No rules there." },
      ]);
      expect(asked).toEqual([A, C, B, D, E].map(({ environmentId }) => environmentId));
    }),
  );
});

describe("createComputerAtoms", () => {
  const preview: HarnessSessionPreview = {
    code: CODE,
    title: "A ticket",
    stage: 6,
    stageLabel: null,
    blockedReason: null,
    project: null,
    folder: "/projects/app",
  };
  type Answer = Deferred.Deferred<ReadonlyArray<HarnessTicketCoordinator>, HarnessToolsError>;

  /** Two computers; each request for a computer's open tickets waits for the test's answer. */
  const setup = Effect.gen(function* () {
    const asked = yield* Queue.unbounded<{ readonly on: string; readonly answer: Answer }>();
    const previewed: string[] = [];
    const supervisors = new Map<string, EnvironmentSupervisor["Service"]>();
    for (const { environmentId, name } of [A, B]) {
      const client = {
        [HARNESS_TOOLS_WS_METHODS.ticketCoordinators]: () =>
          Effect.gen(function* () {
            const answer = yield* Deferred.make<
              ReadonlyArray<HarnessTicketCoordinator>,
              HarnessToolsError
            >();
            yield* Queue.offer(asked, { on: name, answer });
            return yield* Deferred.await(answer);
          }),
        [HARNESS_TOOLS_WS_METHODS.sessionPreview]: () =>
          Effect.sync(() => {
            previewed.push(name);
            return preview;
          }),
      } as unknown as RpcSession["client"];
      supervisors.set(
        environmentId,
        EnvironmentSupervisor.of({
          target: { environmentId, label: name },
          state: yield* SubscriptionRef.make({
            ...AVAILABLE_CONNECTION_STATE,
            phase: "connected" as const,
          }),
          session: yield* SubscriptionRef.make(Option.some({ client })),
        } as unknown as EnvironmentSupervisor["Service"]),
      );
    }
    const environments = EnvironmentRegistry.of({
      run: (id, effect) =>
        Effect.provideService(effect, EnvironmentSupervisor, supervisors.get(id)!),
      followStream: (id, stream) =>
        Stream.provideService(stream, EnvironmentSupervisor, supervisors.get(id)!),
    } as Pick<
      EnvironmentRegistry["Service"],
      "run" | "followStream"
    > as EnvironmentRegistry["Service"]);
    const registry = yield* Effect.acquireRelease(
      Effect.sync(() => AtomRegistry.make({ defaultIdleTTL: 60_000 })),
      (atoms) => Effect.sync(() => atoms.dispose()),
    );
    const computersAtom = Atom.make<ReadonlyArray<Computer>>([A, B]).pipe(Atom.keepAlive);
    const shellsAtom = Atom.make<ReadonlyArray<EnvironmentThreadShell>>([]).pipe(Atom.keepAlive);
    /** One entry each time nobody reads the chats any more. */
    const released = yield* Queue.unbounded<void>();
    const readShellsAtom = Atom.make((get) => {
      get.addFinalizer(() => Queue.offerUnsafe(released, undefined));
      return get(shellsAtom);
    }).pipe(Atom.setIdleTTL(0));
    const atoms = createComputerAtoms(
      Atom.runtime(Layer.succeed(EnvironmentRegistry, environments)),
      { computersAtom, shellsAtom: readShellsAtom },
    );
    /** Everything the atom says from now on. */
    const follow = <T>(atom: Atom.Atom<T>) =>
      Effect.gen(function* () {
        const values = yield* Queue.unbounded<T>();
        registry.subscribe(atom, (value) => Queue.offerUnsafe(values, value), { immediate: true });
        return values;
      });
    return { asked, previewed, released, registry, computersAtom, shellsAtom, atoms, follow };
  });

  it.effect("says that nobody has the ticket only after every computer answered", () =>
    Effect.gen(function* () {
      const test = yield* setup;
      const homes = yield* test.follow(test.atoms.ticketHomeAtom(CODE));
      expect(yield* Queue.take(homes)).toBeNull();
      const first = yield* Queue.take(test.asked);
      const second = yield* Queue.take(test.asked);
      yield* Deferred.succeed(first.answer, []);
      expect(test.registry.get(test.atoms.ticketHomeAtom(CODE))).toBeNull();
      yield* Deferred.succeed(second.answer, []);
      expect(yield* Queue.take(homes)).toEqual({ kind: "none" });

      // It goes away: its earlier "no" is worth nothing.
      test.registry.set(test.computersAtom, [A, B_OFF]);
      expect(yield* Queue.take(homes)).toEqual({ kind: "unsure", notConnected: [B_OFF] });

      // Somebody starts it there and it comes back.
      test.registry.set(test.shellsAtom, [chat(B, "b")]);
      expect(yield* Queue.take(homes)).toEqual({ kind: "on", computer: B_OFF, threadId: "b" });
    }).pipe(Effect.scoped),
  );

  it.effect("finds a chat only its computer knows, and is unsure when that one can't say", () =>
    Effect.gen(function* () {
      const test = yield* setup;
      const homes = yield* test.follow(test.atoms.ticketHomeAtom(CODE));
      expect(yield* Queue.take(homes)).toBeNull();
      for (let count = 0; count < 2; count++) {
        const { on, answer } = yield* Queue.take(test.asked);
        yield* Deferred.succeed(
          answer,
          on === B.name ? [{ code: CODE, threadId: "b", state: "idle" }] : [],
        );
      }
      expect(yield* Queue.take(homes)).toEqual({ kind: "on", computer: B, threadId: "b" });
      const others = yield* test.follow(test.atoms.ticketHomeAtom("ABC-161"));
      expect(yield* Queue.take(others)).toEqual({ kind: "none" });
    }).pipe(Effect.scoped),
  );

  it.effect(
    "tells no ticket code to a computer that is not the owner's, and finds none there",
    () =>
      Effect.gen(function* () {
        const test = yield* setup;
        const theirs = computer("Mac B", true, false);
        test.registry.set(test.computersAtom, [A, theirs]);
        test.registry.set(test.shellsAtom, [chat(theirs, "b")]);
        const homes = yield* test.follow(test.atoms.ticketHomeAtom(CODE));
        expect(yield* Queue.take(homes)).toBeNull();
        const { on, answer } = yield* Queue.take(test.asked);
        expect(on).toBe(A.name);
        yield* Deferred.succeed(answer, []);
        expect(yield* Queue.take(homes)).toEqual({ kind: "none" });
        expect(yield* Queue.size(test.asked)).toBe(0);

        const choices = yield* test.follow(test.atoms.startChoicesAtom(CODE));
        while ((yield* Queue.take(choices)) === null);
        expect(test.previewed).toEqual([A.name]);
        expect(test.registry.get(test.atoms.startChoicesAtom(CODE))).toEqual([ready(A)]);
      }).pipe(Effect.scoped),
  );

  it.effect("asks a computer only once it is known to be the owner's", () =>
    Effect.gen(function* () {
      const test = yield* setup;
      const unknown = computer("Mac B", true, null);
      test.registry.set(test.computersAtom, [A, unknown]);
      const homes = yield* test.follow(test.atoms.ticketHomeAtom(CODE));
      yield* Deferred.succeed((yield* Queue.take(test.asked)).answer, []);
      // Nobody can say yet that the ticket is nowhere.
      expect(test.registry.get(test.atoms.ticketHomeAtom(CODE))).toBeNull();
      expect(yield* Queue.size(test.asked)).toBe(0);
      test.registry.set(test.computersAtom, [A, B]);
      const { on, answer } = yield* Queue.take(test.asked);
      expect(on).toBe(B.name);
      yield* Deferred.succeed(answer, []);
      expect(yield* Queue.take(homes)).toBeNull();
      expect(yield* Queue.take(homes)).toEqual({ kind: "none" });
      // One that is off and was never asked for its rights can still have the ticket.
      const off = computer("Mac B", false, null);
      test.registry.set(test.computersAtom, [A, off]);
      expect(yield* Queue.take(homes)).toEqual({ kind: "unsure", notConnected: [off] });
    }).pipe(Effect.scoped),
  );

  it.effect("asks again for the next lookup of the same ticket", () =>
    Effect.gen(function* () {
      const test = yield* setup;
      const lookUp = Effect.gen(function* () {
        const homes = yield* Queue.unbounded<TicketHome | null>();
        const stop = test.registry.subscribe(
          test.atoms.ticketHomeAtom(CODE),
          (home) => Queue.offerUnsafe(homes, home),
          { immediate: true },
        );
        return { homes, stop };
      });
      const first = yield* lookUp;
      for (let count = 0; count < 2; count++) {
        yield* Deferred.succeed((yield* Queue.take(test.asked)).answer, []);
      }
      expect(yield* Queue.take(first.homes)).toBeNull();
      expect(yield* Queue.take(first.homes)).toEqual({ kind: "none" });
      first.stop();
      yield* Queue.take(test.released);
      const second = yield* lookUp;
      expect(yield* Queue.take(second.homes)).toBeNull();
      yield* Queue.take(test.asked);
    }).pipe(Effect.scoped),
  );

  it.effect("is unsure about a connected computer that can't say which tickets are open", () =>
    Effect.gen(function* () {
      const test = yield* setup;
      const homes = yield* test.follow(test.atoms.ticketHomeAtom(CODE));
      expect(yield* Queue.take(homes)).toBeNull();
      for (let count = 0; count < 2; count++) {
        const { on, answer } = yield* Queue.take(test.asked);
        yield* on === B.name
          ? Deferred.fail(
              answer,
              new HarnessToolsError({
                operation: "coordinators",
                reason: "unexpected",
                detail: "",
              }),
            )
          : Deferred.succeed(answer, []);
      }
      expect(yield* Queue.take(homes)).toEqual({ kind: "unsure", notConnected: [B] });
    }).pipe(Effect.scoped),
  );

  it.effect("lets go of a chat that is archived while its ticket is looked at", () =>
    Effect.gen(function* () {
      const test = yield* setup;
      test.registry.set(test.shellsAtom, [chat(B, "b")]);
      const homes = yield* test.follow(test.atoms.ticketHomeAtom(CODE));
      for (let count = 0; count < 2; count++) {
        const { on, answer } = yield* Queue.take(test.asked);
        yield* Deferred.succeed(
          answer,
          on === B.name ? [{ code: CODE, threadId: "b", state: "idle" }] : [],
        );
      }
      expect(yield* Queue.take(homes)).toEqual({ kind: "on", computer: B, threadId: "b" });

      test.registry.set(test.shellsAtom, []);
      expect(yield* Queue.take(homes)).toBeNull();
      const again = yield* Queue.take(test.asked);
      expect(again.on).toBe(B.name);
      yield* Deferred.succeed(again.answer, []);
      expect(yield* Queue.take(homes)).toEqual({ kind: "none" });
    }).pipe(Effect.scoped),
  );

  it.effect("asks the connected computers again when one comes or goes", () =>
    Effect.gen(function* () {
      const test = yield* setup;
      test.registry.set(test.computersAtom, [A, B_OFF]);
      const choices = yield* test.follow(test.atoms.startChoicesAtom(CODE));
      const settled = Queue.take(choices).pipe(Effect.repeat({ until: (value) => value !== null }));
      expect(yield* settled).toEqual([ready(A), { kind: "notConnected", computer: B_OFF }]);
      expect(test.previewed).toEqual([A.name]);
      test.registry.set(test.computersAtom, [A, B]);
      expect(yield* settled).toEqual([ready(A), ready(B)]);
    }).pipe(Effect.scoped),
  );
});

it("keeps a computer's last answer until it refuses to tell it", () => {
  const before = AsyncResult.success<ReadonlyArray<string>, unknown>(["card"]);
  const after = (error: unknown) =>
    Option.getOrNull(
      lastAnswer(
        AsyncResult.failureWithPrevious(Cause.fail(error), { previous: Option.some(before) }),
      ),
    );
  expect(Option.getOrNull(lastAnswer(before))).toEqual(["card"]);
  expect(after(new Error("The connection closed."))).toEqual(["card"]);
  const requiredScope = "orchestration:read" as const;
  expect(after(new EnvironmentAuthorizationError({ message: "No.", requiredScope }))).toBeNull();
});

it("counts a computer as the owner's by its word, or while it is off and never gave one", () => {
  const ids = ownComputerIds([
    A,
    B_OFF,
    computer("theirs", true, false),
    computer("theirs, off", false, false),
    computer("connecting", true, null),
    computer("never told", false, null),
  ]);
  expect([...ids]).toEqual(["env-Mac A", "env-Mac B", "env-never told"]);
});

it("lists the chats of a computer until its rights were read and deny it", () => {
  const theirs = computer("theirs", true, false);
  const ids = (...computers: ReadonlyArray<Computer>) => [...listedComputerIds(computers)];
  expect(
    ids(A, theirs, computer("connecting", true, null), computer("never told", false, null), {
      ...computer("can't be read", true, false),
      isUnread: true,
    }),
  ).toEqual(["env-Mac A", "env-connecting", "env-never told", "env-can't be read"]);
  // All there is.
  expect(ids(theirs)).toEqual(["env-theirs"]);
});
