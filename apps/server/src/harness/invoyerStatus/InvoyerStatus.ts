import type { HarnessChatStep } from "@t3tools/contracts/harnessSessions";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { INVOYER_KIND, INVOYER_ORIGIN } from "@t3tools/issue-tracker-invoyer/shared/issueUrl";
import * as IssueTrackerHost from "@t3tools/source-control-core/server/IssueTrackerHost";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import { ServerEnvironment } from "../../environment/ServerEnvironment.ts";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import { forkParked } from "../../serverActivation.ts";
import { NextSteps } from "../steps/NextSteps.ts";
import { liveCheckOf, LiveSteps } from "../tests/LiveSteps.ts";
import { TestStore } from "../tests/TestStore.ts";
import { ticketCodeOf } from "../tickets/sessionRule.ts";
import { plainLine, type TicketStatus, ticketStatus } from "./ticketStatus.ts";

// Tells Invoyer what this computer's chats work on, for its Today page. Nobody waits for it, and
// nobody hears of it when it fails: it tries again later, and the whole list goes each time.

const ROUTE = `${INVOYER_ORIGIN}/api/v1/resolver/status`;
const MAX_TICKETS = 200;
/** Changes come in bursts; what is sent is how the chats stand after one. */
const BURST_MS = 2_000;
const HEARTBEAT_MS = 60_000;
const REQUEST_TIMEOUT = "15 seconds";
/** Between two tries while Invoyer does not know the route, and the longest wait after errors. */
const RARELY_MS = 15 * 60_000;

/** How long the first list waits for tickets that are still being read after a start. */
const FIRST_READ_MS = 30_000;
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

interface Answer {
  readonly status: number;
  readonly retryAfterMs: number | null;
  readonly json: unknown;
}

/** What a refusal named, without a value from the list it refused. */
function refusalOf(json: unknown): string {
  const { message, errors } = (typeof json === "object" && json !== null ? json : {}) as {
    readonly message?: unknown;
    readonly errors?: unknown;
  };
  const fields =
    typeof errors === "object" && errors !== null ? Object.keys(errors).slice(0, 10) : [];
  const said = typeof message === "string" ? plainLine(message) : null;
  return [said, fields.join(", ")].filter(Boolean).join(" · ") || "no reason given";
}

const make = Effect.gen(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;
  const nextSteps = yield* NextSteps;
  const tests = yield* TestStore;
  const liveSteps = yield* LiveSteps;
  const environment = yield* ServerEnvironment;
  const trackers = yield* IssueTrackerHost.IssueTrackerHost;
  const httpClient = yield* HttpClient.HttpClient;
  const computerId = yield* environment.getEnvironmentId;

  const steps = new Map<string, HarnessChatStep>();
  let started = false;
  const changed = yield* Queue.sliding<void>(1);
  const requests = yield* FiberSet.make<void>();

  /** Nothing is sent before this; where the list itself was refused, a changed one is. */
  let restUntil = 0;
  let listRefused = false;
  let failures = 0;
  /** When the list goes again although nothing changed. */
  let nextAt = (yield* Clock.currentTimeMillis) + FIRST_READ_MS;
  /** The newest try: an older one that answers late decides nothing. */
  let tries = 0;
  let sent = "";
  /** The sign-in lists were sent with, so they can be taken back after it is gone here. */
  let usedToken: string | null = null;
  let refusedToken: string | null = null;
  let refusal: string | null = null;

  const request = (method: "PUT" | "DELETE", url: string, token: string, body?: unknown) => {
    const base = HttpClientRequest.make(method)(url).pipe(
      HttpClientRequest.acceptJson,
      HttpClientRequest.bearerToken(token),
      HttpClientRequest.setHeader("User-Agent", "Resolver"),
    );
    return Effect.gen(function* () {
      const response = yield* httpClient.execute(
        body === undefined ? base : base.pipe(HttpClientRequest.bodyJsonUnsafe(body)),
      );
      const seconds = Number(response.headers["retry-after"]);
      return {
        status: response.status,
        retryAfterMs: Number.isFinite(seconds) && seconds > 0 ? seconds * 1_000 : null,
        json: yield* response.json.pipe(Effect.orElseSucceed(() => null)),
      } satisfies Answer;
    }).pipe(Effect.timeout(REQUEST_TIMEOUT), Effect.option);
  };

  /** Undefined when it can't be read now, which is no sign-out. */
  const readToken = trackers.credentials.get(INVOYER_KIND).pipe(
    Effect.map((found) => (Option.isSome(found) ? found.value.token : null)),
    Effect.orElseSucceed(() => undefined),
  );

  /** The tickets whose chat is here, each once: by the chat that carries it. */
  const statuses = Effect.fn("InvoyerStatus.statuses")(function* () {
    // Only the chat that carries its ticket has a stage.
    const carriers = [...steps.values()].filter(({ stage }) => stage !== undefined);
    if (carriers.length === 0) return [];
    const { threads } = yield* engine.getShellSnapshot({
      location: "active",
      threadIds: carriers.map(({ threadId }) => ThreadId.make(threadId)),
    });
    const codes = new Map(threads.map((shell) => [shell.id as string, ticketCodeOf(shell)]));
    const newest = yield* tests.newest;
    const live = yield* liveSteps.all;
    const found = new Map<string, TicketStatus>();
    for (const chat of carriers) {
      const code = codes.get(chat.threadId) ?? null;
      if (code === null) continue;
      const test = newest.find(({ ticket }) => ticket === code);
      const step = live.find(({ ticket, run }) => ticket === code && run === test?.run);
      const check = liveCheckOf(step, test?.record?.live ?? null);
      const status = ticketStatus({
        code,
        chat,
        question: yield* nextSteps.questionOf(chat.threadId),
        verifiedAt: check?.state === "good" ? check.at : null,
      });
      if (status !== null) found.set(code, status);
    }
    return [...found.values()]
      .toSorted((a, b) => Date.parse(b.since) - Date.parse(a.since))
      .slice(0, MAX_TICKETS);
  });

  const takeIn = Effect.fnUntraced(function* (token: string, answer: Option.Option<Answer>) {
    const now = yield* Clock.currentTimeMillis;
    listRefused = false;
    const status = Option.isSome(answer) ? answer.value.status : 0;
    if (status >= 200 && status < 300) {
      failures = 0;
      restUntil = 0;
      refusal = null;
      return;
    }
    if (status === 401 || status === 403) {
      refusedToken = token;
      return;
    }
    if (status === 404) {
      restUntil = now + RARELY_MS;
      return;
    }
    if (Option.isSome(answer) && status >= 400 && status < 500 && status !== 429) {
      const why = `${status}: ${refusalOf(answer.value.json)}`;
      // Which ticket of the list it was differs from try to try.
      const kind = why.replace(/\d+/gu, "#");
      if (kind !== refusal) {
        yield* Effect.logWarning("Resolver: Invoyer did not take the chats' status", { why });
      }
      refusal = kind;
      listRefused = true;
      restUntil = now + RARELY_MS;
      return;
    }
    // No answer is mostly this computer without a network: it must not look off long after that.
    if (Option.isNone(answer)) {
      restUntil = now + HEARTBEAT_MS;
      return;
    }
    failures += 1;
    const asked = answer.value.retryAfterMs ?? 0;
    const backoff = HEARTBEAT_MS * 2 ** Math.min(failures - 1, 4);
    restUntil = now + Math.min(RARELY_MS, Math.max(backoff, asked));
  });

  const takeBack = Effect.fnUntraced(function* (token: string) {
    usedToken = null;
    restUntil = 0;
    failures = 0;
    sent = "";
    // One on its way would put the list back.
    yield* FiberSet.clear(requests);
    yield* FiberSet.run(
      requests,
      request("DELETE", `${ROUTE}/${encodeURIComponent(computerId)}`, token).pipe(Effect.asVoid),
    );
  });

  const report = Effect.fn("InvoyerStatus.report")(function* () {
    const token = yield* readToken;
    if (token === undefined) return;
    if (usedToken !== null && usedToken !== token) yield* takeBack(usedToken);
    if (token === null) refusedToken = null;
    if (token === null || token === refusedToken) return;
    const now = yield* Clock.currentTimeMillis;
    if (now < restUntil && !listRefused) return;
    // A chat whose ticket is being read would be missing from the list.
    const isReading = [...steps.values()].some(
      ({ step }) => step.kind === "unread" && !step.failed,
    );
    if (!started || (isReading && now < nextAt)) return;
    const tickets = yield* statuses();
    const { label } = yield* environment.getDescriptor;
    const text = encodeJson([label, tickets]);
    if (text === sent && now < Math.max(nextAt, restUntil)) return;
    sent = text;
    usedToken = token;
    nextAt = now + HEARTBEAT_MS;
    const mine = ++tries;
    yield* FiberSet.run(
      requests,
      request("PUT", ROUTE, token, {
        computer: { id: computerId, name: label },
        sent_at: DateTime.formatIso(DateTime.makeUnsafe(now)),
        tickets,
      }).pipe(Effect.flatMap((answer) => (mine === tries ? takeIn(token, answer) : Effect.void))),
    );
  });

  const watch = Stream.runForEach(nextSteps.changes, (change) =>
    Effect.suspend(() => {
      if (change.reset) steps.clear();
      for (const chat of change.steps) steps.set(chat.threadId, chat);
      for (const id of change.gone) steps.delete(id);
      started = true;
      return Queue.offer(changed, undefined);
    }),
  );

  const run = Effect.gen(function* () {
    yield* Effect.forkScoped(watch);
    while (true) {
      const now = yield* Clock.currentTimeMillis;
      const wait = Math.max(restUntil, nextAt) - now;
      const change = yield* Queue.take(changed).pipe(
        Effect.timeoutOption(wait > 0 ? Math.min(wait, HEARTBEAT_MS) : HEARTBEAT_MS),
      );
      if (Option.isSome(change)) {
        yield* Effect.sleep(BURST_MS);
        yield* Queue.clear(changed);
      }
      yield* report().pipe(
        Effect.catchCause((cause) =>
          Effect.logDebug("Resolver: the chats' status was not sent", cause),
        ),
      );
    }
  });
  yield* forkParked(run.pipe(Effect.scoped));
});

export const layer = Layer.effectDiscard(make);
