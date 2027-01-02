/**
 * The only path that writes to Invoyer. Owner writes take an `OwnerConfirmation` that only the
 * ticket RPC handlers mint; `updateTicket` is the agent's report on its own task. Invoyer
 * ignores unknown fields and still answers 200, so every write is read back before it counts.
 * Ported from Harness `invoyer.rs`, `tickets.rs`, `owner_requests.rs`, `time_entries.rs`.
 */
import {
  TICKET_STAGE_BLOCKED,
  TICKET_STAGE_VERIFIED_LIVE,
  TicketError,
  type TicketCommentsPage,
  type TicketDetail,
  type TicketErrorReason,
  type TicketProject,
  type TicketSummary,
  type TicketWriteResult,
  type TicketsAddTimeEntryInput,
  type TicketsCreateSubtaskInput,
  type TicketsCreateTaskInput,
} from "@t3tools/contracts/tickets";
import * as InvoyerApi from "@t3tools/issue-tracker-invoyer/server/InvoyerApi";
import {
  INVOYER_KIND,
  INVOYER_ORIGIN,
  taskCode,
  ticketUrl,
} from "@t3tools/issue-tracker-invoyer/shared/issueUrl";
import type { IssueTrackerError } from "@t3tools/source-control-core/server/IssueTracker";
import * as IssueTrackerHost from "@t3tools/source-control-core/server/IssueTrackerHost";
import * as Cache from "effect/Cache";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import { parseHandoff } from "./handoff.ts";

const CONFIRMATION_TTL_MS = 60_000;
import { isOwnerConfirmation, type OwnerConfirmation } from "./ownerConfirmation.ts";

const REQUEST_TIMEOUT = "15 seconds";
/** A ticket is shown without its address rather than late. */
const URL_TIMEOUT = "3 seconds";
const MAX_HOURS = 24;
const MAX_DESCRIPTION = 2_000;
const MAX_COMMENT_PAGES = 50;

const Text = Schema.optional(Schema.NullOr(Schema.String));
const Hours = Schema.optional(Schema.NullOr(Schema.Union([Schema.Number, Schema.String])));
const InvoyerTask = Schema.Struct({
  ticket_id: Schema.String,
  uuid: Text,
  title: Schema.String,
  internal_stage: Schema.Number,
  internal_stage_label: Text,
  internal_stage_blocked_reason: Text,
  status_label: Text,
  project: Schema.optional(
    Schema.NullOr(Schema.Struct({ id: Schema.Number, name: Schema.String })),
  ),
  parent: Schema.optional(Schema.NullOr(Schema.Struct({ ticket_id: Text }))),
  subtask_number: Schema.optional(Schema.NullOr(Schema.Number)),
  gameplan: Text,
  scope: Text,
  acceptance_criteria: Text,
  test_qa_plan: Text,
  flowchart: Text,
  internal_description: Text,
  estimated_hours: Hours,
  logged_hours: Hours,
});
type InvoyerTask = typeof InvoyerTask.Type;
type InvoyerCommentsPage = Effect.Success<
  ReturnType<InvoyerApi.InvoyerApi["Service"]["getComments"]>
>;
const decodeTask = Schema.decodeUnknownEffect(Schema.Struct({ data: InvoyerTask }));

export interface UpdateTicketInput {
  readonly code: string;
  readonly stage?: number | undefined;
  readonly blockedReason?: string | undefined;
  readonly flowchart?: string | undefined;
  readonly internalDescription?: string | undefined;
}

/** Where Invoyer last said a ticket stands. */
export interface TicketReading {
  readonly code: string;
  readonly stage: number;
  readonly stageLabel: string | null;
  readonly blockedReason: string | null;
}

/** 11 Shipped and 12 Verified live. */
export const isShipped = (stage: number): boolean =>
  stage === TICKET_STAGE_VERIFIED_LIVE - 1 || stage === TICKET_STAGE_VERIFIED_LIVE;

type Read<A> = Effect.Effect<A, TicketError>;
type Write = Effect.Effect<TicketWriteResult, TicketError>;

export class TicketService extends Context.Service<
  TicketService,
  {
    readonly today: (date: string) => Read<ReadonlyArray<TicketSummary>>;
    readonly get: (code: string) => Read<TicketDetail>;
    readonly comments: (code: string, page?: number) => Read<TicketCommentsPage>;
    readonly projects: () => Read<ReadonlyArray<TicketProject>>;
    /** The clone addresses of a project's repositories, its primary one first; kept a while. */
    readonly repositories: (projectId: number) => Read<ReadonlyArray<string>>;
    /** `html` posts as written, client-visible. */
    readonly postComment: (owner: OwnerConfirmation, code: string, html: string) => Write;
    readonly createTask: (owner: OwnerConfirmation, input: TicketsCreateTaskInput) => Write;
    readonly createSubtask: (owner: OwnerConfirmation, input: TicketsCreateSubtaskInput) => Write;
    readonly addTimeEntry: (owner: OwnerConfirmation, input: TicketsAddTimeEntryInput) => Write;
    readonly setStage: (
      owner: OwnerConfirmation,
      code: string,
      stage: number,
      blockedReason?: string,
      /** Only while the ticket is there; one at `stage` already is confirmed. */
      from?: number,
    ) => Write;
    /** The agent's own progress report: stage (never 12), flowchart and handoff. */
    readonly updateTicket: (input: UpdateTicketInput) => Write;
    /** Whether an Invoyer token is stored; no request is made. */
    readonly connected: () => Effect.Effect<boolean>;
    /** Where each ticket stands, every time anything here reads or writes one, from now on. */
    readonly readings: Stream.Stream<TicketReading>;
    /** Its last reading when that says shipped, else null; no request is made. */
    readonly shipped: (code: string) => Effect.Effect<TicketReading | null>;
    /** A ticket became shipped, or is no longer. */
    readonly shippedChanges: Stream.Stream<void>;
  }
>()("t3/harness/tickets/TicketService") {}

const fail = (operation: string, reason: TicketErrorReason, detail: string) =>
  new TicketError({ operation, reason, detail });

const fromTracker = (error: IssueTrackerError) =>
  fail(
    error.operation,
    error.reason === "failed" || error.reason === "missing-tool" ? "unreachable" : error.reason,
    error.detail,
  );

const confirmed = (message: string, code: string | null = null): TicketWriteResult => ({
  outcome: "confirmed",
  message,
  code,
});
const notConfirmed = (message: string, code: string | null = null): TicketWriteResult => ({
  outcome: "not_confirmed",
  message: `${message} Check the ticket in Invoyer before sending this again.`,
  code,
});

const text = (value: string | null | undefined) => {
  const trimmed = value?.trim() ?? "";
  return trimmed === "" ? null : trimmed;
};
const hours = (value: number | string | null | undefined) => {
  const parsed = typeof value === "string" ? Number(value.replace(",", ".")) : value;
  return typeof parsed === "number" && Number.isFinite(parsed) ? parsed : null;
};

const readingOf = (task: {
  readonly ticket_id: string;
  readonly internal_stage: number;
  readonly internal_stage_label?: string | null | undefined;
  readonly internal_stage_blocked_reason?: string | null | undefined;
}): TicketReading => ({
  code: task.ticket_id,
  stage: task.internal_stage,
  stageLabel: text(task.internal_stage_label),
  blockedReason: text(task.internal_stage_blocked_reason),
});

const record = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

function toDetail(task: InvoyerTask): TicketDetail {
  return {
    code: task.ticket_id,
    title: task.title,
    stage: task.internal_stage,
    stageLabel: text(task.internal_stage_label),
    blockedReason: text(task.internal_stage_blocked_reason),
    status: text(task.status_label),
    project: task.project ?? null,
    parentCode: text(task.parent?.ticket_id),
    gameplan: task.gameplan ?? null,
    scope: task.scope ?? null,
    acceptanceCriteria: task.acceptance_criteria ?? null,
    testQaPlan: task.test_qa_plan ?? null,
    flowchart: task.flowchart ?? null,
    estimatedHours: hours(task.estimated_hours),
    loggedHours: hours(task.logged_hours),
    handoff: parseHandoff(task.internal_description ?? null),
  };
}

/** Escaped text, one `<p>` per non-empty line, as Invoyer's comment field expects. */
export function commentHtml(plain: string): string {
  const escape = (line: string) =>
    line
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#39;");
  return plain
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .map((line) => `<p>${escape(line)}</p>`)
    .join("");
}

/** Hours as Invoyer's text: above 0, at most 24, two decimals. */
export function timeEntryHours(value: number): string | null {
  return Number.isFinite(value) && value > 0 && value <= MAX_HOURS
    ? String(Math.round(value * 100) / 100)
    : null;
}

export const make = Effect.gen(function* () {
  const httpClient = yield* HttpClient.HttpClient;
  const host = yield* IssueTrackerHost.IssueTrackerHost;
  const api = yield* InvoyerApi.InvoyerApi;
  // Invoyer's project list names none, so the Projects page asks once per project.
  const repositories = yield* Cache.makeWith(
    (projectId: number) => api.listRepositories(projectId).pipe(Effect.mapError(fromTracker)),
    {
      capacity: 500,
      timeToLive: (exit) => (Exit.isSuccess(exit) ? Duration.minutes(5) : Duration.zero),
    },
  );
  // It never changes, so each project is asked once.
  const projectUuids = yield* Cache.makeWith(api.getProjectUuid, {
    capacity: 500,
    timeToLive: (exit) => (Exit.isSuccess(exit) ? Duration.infinity : Duration.minutes(1)),
  });
  const urlOf = Effect.fn("TicketService.urlOf")(function* ({ uuid, project }: InvoyerTask) {
    if (uuid == null || project == null) return null;
    return yield* Cache.get(projectUuids, project.id).pipe(
      Effect.timeout(URL_TIMEOUT),
      Effect.map((projectUuid) => ticketUrl(projectUuid, uuid)),
      Effect.orElseSucceed(() => null),
    );
  });
  const readings = yield* PubSub.unbounded<TicketReading>();
  const shipped = yield* SubscriptionRef.make<ReadonlyMap<string, TicketReading>>(new Map());
  const learn = Effect.fnUntraced(function* (news: ReadonlyArray<TicketReading>) {
    yield* SubscriptionRef.update(shipped, (known) => {
      const isNews = ({ code, stage }: TicketReading) => known.get(code)?.stage !== stage;
      if (!news.some((one) => (isShipped(one.stage) ? isNews(one) : known.has(one.code)))) {
        return known;
      }
      const after = new Map(known);
      for (const one of news) {
        if (isShipped(one.stage)) after.set(one.code, one);
        else after.delete(one.code);
      }
      return after;
    });
    yield* PubSub.publishAll(readings, news);
  });

  const validCode = (operation: string, raw: string) => {
    const code = taskCode(raw);
    return code === null
      ? Effect.fail(fail(operation, "invalid", `"${raw.trim()}" is not an Invoyer task code.`))
      : Effect.succeed(code);
  };

  const requireOwner = (operation: string, owner: OwnerConfirmation) =>
    isOwnerConfirmation(owner)
      ? Effect.void
      : Effect.fail(
          fail(operation, "owner-confirmation-required", "This write waits for the owner's click."),
        );

  const token = (operation: string) =>
    host.credentials.get(INVOYER_KIND).pipe(
      Effect.mapError(fromTracker),
      Effect.flatMap((credential) =>
        credential._tag === "Some"
          ? Effect.succeed(credential.value.token)
          : Effect.fail(fail(operation, "unauthenticated", "Invoyer is not connected.")),
      ),
    );

  /** One request, never retried. `null` means Invoyer did not answer in time or at all. */
  const send = Effect.fn("TicketService.send")(function* (
    operation: string,
    method: "GET" | "POST" | "PUT",
    path: string,
    body?: unknown,
  ) {
    const bearer = yield* token(operation);
    const base = HttpClientRequest.make(method)(`${INVOYER_ORIGIN}${path}`).pipe(
      HttpClientRequest.acceptJson,
      HttpClientRequest.bearerToken(bearer),
      HttpClientRequest.setHeader("User-Agent", "Resolver"),
    );
    const request = body === undefined ? base : base.pipe(HttpClientRequest.bodyJsonUnsafe(body));
    return yield* Effect.gen(function* () {
      const response = yield* httpClient.execute(request);
      const json = yield* response.json.pipe(Effect.orElseSucceed(() => null));
      return { status: response.status, json };
    }).pipe(
      Effect.timeout(REQUEST_TIMEOUT),
      Effect.orElseSucceed(() => null),
    );
  });

  const readTask = Effect.fn("TicketService.readTask")(function* (operation: string, code: string) {
    const answer = yield* send(operation, "GET", `/api/tasks/${code}`);
    if (answer === null) return yield* fail(operation, "unreachable", "Invoyer did not answer.");
    if (answer.status === 401 || answer.status === 403) {
      return yield* fail(operation, "unauthenticated", "Invoyer refused the API token.");
    }
    if (answer.status === 404) return yield* fail(operation, "not-found", `No task ${code}.`);
    if (answer.status === 429) return yield* fail(operation, "rate-limited", "Rate limited.");
    if (answer.status < 200 || answer.status >= 300) {
      return yield* fail(operation, "unreachable", `Invoyer returned HTTP ${answer.status}.`);
    }
    const decoded = yield* decodeTask(answer.json).pipe(
      Effect.mapError(() => fail(operation, "unexpected", "Invoyer returned an unexpected task.")),
    );
    yield* learn([readingOf(decoded.data)]);
    return decoded.data;
  });

  /**
   * Port of Harness `judge`: a 4xx wrote nothing, 2xx counts only when the answer says it worked,
   * anything else is unknown. Returns the answer's `data` for the read-back.
   */
  const write = Effect.fn("TicketService.write")(function* (
    operation: string,
    method: "POST" | "PUT",
    path: string,
    body: unknown,
  ): Effect.fn.Return<
    { readonly data: Record<string, unknown> | null } | TicketWriteResult,
    TicketError
  > {
    const answer = yield* send(operation, method, path, body);
    if (answer === null) return notConfirmed("Invoyer did not answer in time.");
    const json = record(answer.json);
    const said = typeof json?.message === "string" ? json.message.slice(0, 240) : "";
    if (answer.status === 401 || answer.status === 403) {
      return yield* fail(operation, "unauthenticated", "Invoyer refused the API token.");
    }
    if (answer.status === 404) return yield* fail(operation, "not-found", "No such task.");
    if (answer.status === 429) {
      return yield* fail(operation, "rate-limited", "Invoyer's rate limit was reached.");
    }
    if (answer.status >= 400 && answer.status < 500) {
      return yield* fail(operation, "rejected", `Invoyer said no (${answer.status}): ${said}`);
    }
    if (answer.status < 200 || answer.status >= 300) {
      return notConfirmed(`Invoyer answered with an error (${answer.status}).`);
    }
    if (json?.success === false) {
      return yield* fail(operation, "rejected", `Invoyer answered that it did not work: ${said}`);
    }
    const data = record(json?.data);
    if (json?.success !== true && data === null) {
      return notConfirmed("Invoyer answered, but not in a way that says whether it worked.");
    }
    return { data };
  });

  /** Two clicks at the same time make one change. */
  const oneChange = yield* Semaphore.make(1);

  const isResult = (value: unknown): value is TicketWriteResult =>
    record(value)?.outcome !== undefined;

  /** PUT then read the task back; a field that did not arrive is `not_confirmed`. */
  const putTask = Effect.fn("TicketService.putTask")(function* (
    operation: string,
    code: string,
    fields: Record<string, string | number>,
  ) {
    const written = yield* write(operation, "PUT", `/api/tasks/${code}`, fields);
    if (isResult(written)) return { ...written, code };
    const held = yield* readTask(operation, code).pipe(Effect.option);
    if (held._tag === "None") {
      const { internal_stage: stage, internal_stage_blocked_reason: reason } = fields;
      // Done is said only of a ticket that was read.
      if (typeof stage === "number" && stage !== TICKET_STAGE_VERIFIED_LIVE) {
        const blockedReason = typeof reason === "string" ? reason : null;
        yield* learn([{ code, stage, stageLabel: null, blockedReason }]);
      }
      return notConfirmed("The task could not be read back.", code);
    }
    const task: Record<string, unknown> = held.value;
    const kept = Object.entries(fields).every(([name, value]) =>
      // Invoyer may store markup its own way: only that something is there is checked.
      name === "flowchart" || name === "internal_description"
        ? typeof task[name] === "string" && (task[name] as string).trim() !== ""
        : task[name] === value,
    );
    return kept
      ? confirmed("Invoyer kept it.", code)
      : notConfirmed("Invoyer answered, but the task does not show what was written.", code);
  });

  const blockedReasonFor = (operation: string, stage: number, reason: string | undefined) => {
    if (stage !== TICKET_STAGE_BLOCKED) return Effect.succeed(null);
    const trimmed = text(reason);
    return trimmed === null
      ? Effect.fail(fail(operation, "invalid", "Stage 13 Blocked needs a short blocked reason."))
      : Effect.succeed(trimmed);
  };

  const validStage = (operation: string, stage: number) =>
    Number.isInteger(stage) && stage >= 1 && stage <= 13
      ? Effect.void
      : Effect.fail(fail(operation, "invalid", "The stage is a number from 1 to 13."));

  const createChecked = Effect.fn("TicketService.createChecked")(function* (
    operation: string,
    path: string,
    body: Record<string, unknown>,
    check: (task: InvoyerTask) => boolean,
  ) {
    const title = text(body.title as string);
    if (title === null) return yield* fail(operation, "invalid", "A task needs a title.");
    const written = yield* write(operation, "POST", path, { ...body, title });
    if (isResult(written)) return written;
    const code = taskCode(
      typeof written.data?.ticket_id === "string" ? written.data.ticket_id : "",
    );
    if (code === null) return notConfirmed("Invoyer's answer names no task code.");
    const held = yield* readTask(operation, code).pipe(Effect.option);
    if (held._tag === "None") return notConfirmed(`${code} could not be read back.`, code);
    return check(held.value) && held.value.title === title
      ? confirmed(`Invoyer created ${code}.`, code)
      : notConfirmed(`Invoyer created ${code}, but not as asked.`, code);
  });

  // The Today and Part pages re-read today often; a ticket's confirmation is read once a minute.
  const confirmations = new Map<string, { readonly at: number; readonly value?: boolean }>();
  /** `undefined` when the handoff cannot be read: the page shows the part as unknown. */
  const confirmationOf = Effect.fn("TicketService.confirmationOf")(function* (code: string) {
    const now = yield* Clock.currentTimeMillis;
    const cached = confirmations.get(code);
    if (cached !== undefined && now - cached.at < CONFIRMATION_TTL_MS) return cached.value;
    const value = yield* readTask("today", code).pipe(
      Effect.map(
        (task) => parseHandoff(task.internal_description ?? null).authorizationConfirmed === true,
      ),
      Effect.orElseSucceed(() => undefined),
    );
    confirmations.set(code, value === undefined ? { at: now } : { at: now, value });
    return value;
  });

  return TicketService.of({
    readings: Stream.fromPubSub(readings),
    shipped: Effect.fn("TicketService.shipped")(function* (code) {
      return (yield* SubscriptionRef.get(shipped)).get(code) ?? null;
    }),
    shippedChanges: SubscriptionRef.changes(shipped).pipe(
      Stream.changes,
      Stream.drop(1),
      Stream.as(undefined),
    ),
    connected: Effect.fn("TicketService.connected")(function* () {
      return yield* token("connected").pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      );
    }),
    today: Effect.fn("TicketService.today")(function* (date) {
      const rows = yield* api.listSchedule(date).pipe(Effect.mapError(fromTracker));
      const planned = rows.flatMap((row) => {
        const code = taskCode(row.ticket.ticket_id ?? "");
        return code === null ? [] : [{ code, row }];
      });
      yield* learn(planned.map(({ code, row }) => readingOf({ ...row.ticket, ticket_id: code })));
      // Only stages 5–8 route by the coding-start confirmation, so only those handoffs are read.
      return yield* Effect.forEach(
        planned,
        ({ code, row }) =>
          Effect.gen(function* () {
            const stage = row.ticket.internal_stage;
            const confirmed = stage >= 5 && stage <= 8 ? yield* confirmationOf(code) : false;
            return {
              code,
              title: row.ticket.title,
              stage,
              stageLabel: text(row.ticket.internal_stage_label),
              blockedReason: text(row.ticket.internal_stage_blocked_reason),
              project: row.ticket.project ?? null,
              severityLabel: text(row.severity_label),
              dailyStatusLabel: text(row.daily_status_label),
              finished: row.is_finished === true,
              ...(confirmed === undefined ? {} : { authorizationConfirmed: confirmed }),
            };
          }),
        { concurrency: 4 },
      );
    }),
    get: Effect.fn("TicketService.get")(function* (raw) {
      const code = yield* validCode("get", raw);
      const task = yield* readTask("get", code);
      const url = yield* urlOf(task);
      return { ...toDetail(task), ...(url === null ? {} : { url }) };
    }),
    comments: Effect.fn("TicketService.comments")(function* (raw, page = 1) {
      const code = yield* validCode("comments", raw);
      const answer = yield* api.getComments(code, page).pipe(Effect.mapError(fromTracker));
      return {
        comments: answer.comments.map(({ id, createdAt, content }) => ({
          id,
          createdAt,
          body: content?.body ?? "",
          authorName: content?.authorName ?? "",
          internal: content?.internal ?? false,
          ...(content === null ? { unreadable: true } : {}),
        })),
        nextPage: answer.nextPage,
        total: answer.total,
      };
    }),
    projects: Effect.fn("TicketService.projects")(function* () {
      return yield* api.listProjects().pipe(Effect.mapError(fromTracker));
    }),
    repositories: Effect.fn("TicketService.repositories")((projectId) =>
      Cache.get(repositories, projectId),
    ),

    postComment: Effect.fn("TicketService.postComment")(function* (owner, raw, html) {
      yield* requireOwner("postComment", owner);
      const code = yield* validCode("postComment", raw);
      if (html.trim() === "") return yield* fail("postComment", "invalid", "The comment is empty.");
      const written = yield* write("postComment", "POST", `/api/tasks/${code}/comments`, {
        body: html,
      });
      if (isResult(written)) return { ...written, code };
      const id = InvoyerApi.commentId(written.data?.id);
      if (id === null) return notConfirmed("Invoyer's answer names no comment.", code);
      let page: number | null = 1;
      for (let read = 0; page !== null && read < MAX_COMMENT_PAGES; read++) {
        const answer: Option.Option<InvoyerCommentsPage> = yield* api
          .getComments(code, page)
          .pipe(Effect.option);
        if (Option.isNone(answer)) {
          return notConfirmed("The ticket's comments could not be read back.", code);
        }
        if (answer.value.comments.some((comment) => comment.id === id)) {
          return confirmed("Invoyer kept the comment.", code);
        }
        page = answer.value.nextPage;
      }
      return notConfirmed("The comment is not among the ticket's comments.", code);
    }),
    createTask: Effect.fn("TicketService.createTask")(function* (owner, input) {
      yield* requireOwner("createTask", owner);
      return yield* createChecked(
        "createTask",
        "/api/tasks",
        {
          title: input.title,
          type: input.type,
          scope: input.scope,
          internal_stage: 1,
          project_id: input.projectId,
        },
        (task) => task.project?.id === input.projectId,
      );
    }),
    createSubtask: Effect.fn("TicketService.createSubtask")(function* (owner, input) {
      yield* requireOwner("createSubtask", owner);
      const parent = yield* validCode("createSubtask", input.parentCode);
      // Invoyer silently makes a top-level task from a `parent_id` field: only this route files one.
      return yield* createChecked(
        "createSubtask",
        `/api/tasks/${parent}/subtasks`,
        { title: input.title, type: input.type, scope: input.scope, internal_stage: 1 },
        (task) =>
          task.parent != null &&
          task.subtask_number != null &&
          (task.parent.ticket_id == null || task.parent.ticket_id === parent),
      );
    }),
    addTimeEntry: Effect.fn("TicketService.addTimeEntry")(function* (owner, input) {
      yield* requireOwner("addTimeEntry", owner);
      const code = yield* validCode("addTimeEntry", input.code);
      const time = timeEntryHours(input.hours);
      if (time === null) {
        return yield* fail(
          "addTimeEntry",
          "invalid",
          `Hours must be above 0 and at most ${MAX_HOURS}.`,
        );
      }
      const description = input.description.trim();
      if (description === "" || description.length > MAX_DESCRIPTION) {
        return yield* fail(
          "addTimeEntry",
          "invalid",
          "The description must be 1 to 2000 characters.",
        );
      }
      // Invoyer takes the ticket code as `task_id`, and every value as a string.
      const written = yield* write("addTimeEntry", "POST", "/api/time-entries", {
        task_id: code,
        time,
        description,
      });
      if (isResult(written)) return { ...written, code };
      // No time-entry read route is known, so Invoyer's explicit success answer is the check.
      return confirmed("Invoyer booked the time entry.", code);
    }),
    setStage: Effect.fn("TicketService.setStage")(function* (owner, raw, stage, reason, from) {
      yield* requireOwner("setStage", owner);
      const code = yield* validCode("setStage", raw);
      yield* validStage("setStage", stage);
      const blocked = yield* blockedReasonFor("setStage", stage, reason);
      const put = putTask("setStage", code, {
        internal_stage: stage,
        ...(blocked === null ? {} : { internal_stage_blocked_reason: blocked }),
      });
      if (from === undefined) return yield* put;
      return yield* oneChange.withPermits(1)(
        Effect.gen(function* () {
          const { internal_stage: at } = yield* readTask("setStage", code);
          if (at === stage) return confirmed("Invoyer has it already.", code);
          if (at === from) return yield* put;
          return yield* fail(
            "setStage",
            "rejected",
            "The ticket's stage changed meanwhile, so nothing was written.",
          );
        }),
      );
    }),
    updateTicket: Effect.fn("TicketService.updateTicket")(function* (input) {
      const code = yield* validCode("updateTicket", input.code);
      const fields: Record<string, string | number> = {};
      if (input.stage !== undefined) {
        yield* validStage("updateTicket", input.stage);
        if (input.stage === TICKET_STAGE_VERIFIED_LIVE) {
          return yield* fail(
            "updateTicket",
            "invalid",
            "Stage 12 Verified live is set only when the owner confirms the production smoke.",
          );
        }
        const blocked = yield* blockedReasonFor("updateTicket", input.stage, input.blockedReason);
        if (blocked !== null) fields.internal_stage_blocked_reason = blocked;
        if ((yield* readTask("updateTicket", code)).internal_stage === TICKET_STAGE_VERIFIED_LIVE) {
          return yield* fail(
            "updateTicket",
            "invalid",
            "The task is Verified live: only the owner changes its stage now. Send the flowchart or handoff without a stage.",
          );
        }
        fields.internal_stage = input.stage;
      }
      const flowchart = text(input.flowchart);
      if (flowchart !== null) {
        if (flowchart.startsWith("```")) {
          return yield* fail(
            "updateTicket",
            "invalid",
            "The flowchart is raw Mermaid without a code fence: start it with flowchart TD or LR.",
          );
        }
        fields.flowchart = flowchart;
      }
      const handoff = text(input.internalDescription);
      if (handoff !== null) fields.internal_description = handoff;
      if (input.stage === undefined && flowchart === null && handoff === null) {
        return yield* fail(
          "updateTicket",
          "invalid",
          "Nothing to write: give a stage, flowchart or handoff.",
        );
      }
      return yield* putTask("updateTicket", code, fields);
    }),
  });
});

export const layer = Layer.effect(TicketService, make).pipe(Layer.provide(InvoyerApi.layer));
