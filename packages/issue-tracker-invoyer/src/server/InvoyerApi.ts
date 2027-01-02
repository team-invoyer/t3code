/**
 * Invoyer's REST API, read-only. Writes to Invoyer wait for the owner's click and live in the
 * server's ticket service, so nothing reached through the tracker port can change a task.
 */
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SchemaIssue from "effect/SchemaIssue";
import * as SchemaParser from "effect/SchemaParser";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import {
  IssueTrackerError,
  type IssueTrackerCredential,
} from "@t3tools/source-control-core/server/IssueTracker";
import * as IssueTrackerHost from "@t3tools/source-control-core/server/IssueTrackerHost";

import { INVOYER_KIND, INVOYER_ORIGIN, taskCode } from "../shared/issueUrl.ts";

export const KIND = INVOYER_KIND;
const REQUEST_TIMEOUT = "15 seconds";

const Text = Schema.NullOr(Schema.String);
const Project = Schema.Struct({ id: Schema.Number, name: Schema.String });
type InvoyerProject = typeof Project.Type;
const Repository = Schema.Struct({ clone_url: Schema.String, is_primary: Schema.Boolean });

const TicketFields = {
  ticket_id: Schema.String,
  title: Schema.String,
  internal_stage: Schema.Number,
  internal_stage_label: Schema.optional(Text),
  internal_stage_blocked_reason: Schema.optional(Text),
  status_label: Schema.optional(Text),
  project: Schema.optional(Schema.NullOr(Project)),
  created_at: Schema.String,
  updated_at: Schema.String,
  deeplink: Schema.optional(Text),
  url: Schema.optional(Text),
};

const Ticket = Schema.Struct({
  ...TicketFields,
  scope: Schema.optional(Text),
  acceptance_criteria: Schema.optional(Text),
  test_qa_plan: Schema.optional(Text),
  flowchart: Schema.optional(Text),
  estimated_hours: Schema.optional(Schema.NullOr(Schema.Number)),
  logged_hours: Schema.optional(Schema.NullOr(Schema.Number)),
});
export type InvoyerTicket = typeof Ticket.Type;

/** A ticket as the schedule lists it; a row without a code is skipped. */
const PlannedTicket = Schema.Struct({
  is_finished: Schema.optional(Schema.NullOr(Schema.Boolean)),
  severity_label: Schema.optional(Text),
  daily_status_label: Schema.optional(Text),
  ticket: Schema.Struct({ ...TicketFields, ticket_id: Text }),
});
type InvoyerPlannedTicket = typeof PlannedTicket.Type;

const Schedule = Schema.Struct({
  date: Schema.String,
  tickets: Schema.Array(PlannedTicket),
});

const Comment = Schema.Struct({
  body: Schema.optional(Text),
  author: Schema.optional(Schema.NullOr(Schema.Struct({ name: Schema.optional(Text) }))),
  is_internal: Schema.Union([Schema.Boolean, Schema.Literals([0, 1])]),
});
const decodeComment = SchemaParser.decodeUnknownResult(Comment);

export interface InvoyerComment {
  /** Negative when Invoyer's row carries none. */
  readonly id: number;
  /** Empty when Invoyer's row carries none. */
  readonly createdAt: string;
  /** Null when the row is off the known shape: it exists, but cannot be shown. */
  readonly content: {
    readonly body: string;
    readonly authorName: string | null;
    readonly internal: boolean;
  } | null;
}

/** A comment's id, sent as a number or as its digits; null for anything else. */
export function commentId(raw: unknown): number | null {
  const id = typeof raw === "string" && /^\d+$/u.test(raw) ? Number(raw) : raw;
  return typeof id === "number" && Number.isSafeInteger(id) && id > 0 ? id : null;
}

// Rows are decoded one by one: one odd comment must not hide the others.
const CommentsPage = Schema.Struct({
  data: Schema.Array(Schema.Unknown),
  meta: Schema.Struct({
    current_page: Schema.Number,
    last_page: Schema.Number,
    total: Schema.Number,
  }),
});

const fieldPaths = SchemaIssue.makeFormatterStandardSchemaV1();

const fail = (
  operation: string,
  reason: IssueTrackerError["reason"],
  detail: string,
  extra: { readonly retryAt?: number | undefined; readonly cause?: unknown } = {},
) =>
  new IssueTrackerError({
    tracker: KIND,
    operation,
    reason,
    detail,
    ...(extra.retryAt === undefined ? {} : { retryAt: extra.retryAt }),
    ...(extra.cause === undefined ? {} : { cause: extra.cause }),
  });

/** ` invr-595 ` is `INVR-595`; anything that is not a task code never reaches a URL. */
export const normalizeTaskCode = (raw: string) => {
  const code = taskCode(raw);
  return code === null
    ? Effect.fail(
        fail("normalizeTaskCode", "failed", `"${raw.trim()}" is not an Invoyer task code.`),
      )
    : Effect.succeed(code);
};

function retryAt(value: string | undefined, now: number): number | undefined {
  const seconds = /^\d+$/u.test(value?.trim() ?? "") ? Number(value) : Number.NaN;
  return Number.isSafeInteger(seconds) ? now + seconds * 1_000 : undefined;
}

const isEmpty = (data: unknown) =>
  data == null ||
  (Array.isArray(data)
    ? data.length === 0
    : typeof data === "object" && Object.keys(data).length === 0);

export class InvoyerApi extends Context.Service<
  InvoyerApi,
  {
    readonly getTask: (code: string) => Effect.Effect<InvoyerTicket, IssueTrackerError>;
    /** One page, oldest first; `nextPage` is null on the last. */
    readonly getComments: (
      code: string,
      page: number,
    ) => Effect.Effect<
      {
        readonly comments: ReadonlyArray<InvoyerComment>;
        readonly nextPage: number | null;
        readonly total: number;
      },
      IssueTrackerError
    >;
    /** The owner's plan for a day, `YYYY-MM-DD`. */
    readonly listSchedule: (
      date: string,
    ) => Effect.Effect<ReadonlyArray<InvoyerPlannedTicket>, IssueTrackerError>;
    /** Takes the credential so it can vet a new one before it is stored. */
    readonly listProjects: (
      credential?: IssueTrackerCredential,
    ) => Effect.Effect<ReadonlyArray<InvoyerProject>, IssueTrackerError>;
    /** The id a project has in Invoyer's own addresses; the list of projects leaves it out. */
    readonly getProjectUuid: (projectId: number) => Effect.Effect<string, IssueTrackerError>;
    /** The clone addresses of a project's repositories, its primary one first. */
    readonly listRepositories: (
      projectId: number,
    ) => Effect.Effect<ReadonlyArray<string>, IssueTrackerError>;
  }
>()("@t3tools/issue-tracker-invoyer/server/InvoyerApi") {}

export const make = Effect.gen(function* () {
  const httpClient = yield* HttpClient.HttpClient;
  const host = yield* IssueTrackerHost.IssueTrackerHost;

  const storedToken = (operation: string) =>
    host.credentials.get(KIND).pipe(
      Effect.flatMap(
        Effect.fromOption(() =>
          fail(operation, "unauthenticated", "Invoyer is not connected on this server."),
        ),
      ),
      Effect.map((credential) => credential.token),
    );

  const refusal = Effect.fn("InvoyerApi.refusal")(function* (
    operation: string,
    response: HttpClientResponse.HttpClientResponse,
  ): Effect.fn.Return<never, IssueTrackerError> {
    if (response.status === 429) {
      const now = yield* Clock.currentTimeMillis;
      return yield* fail(operation, "rate-limited", "Invoyer's rate limit was reached.", {
        retryAt: retryAt(response.headers["retry-after"], now),
      });
    }
    if (response.status === 401 || response.status === 403) {
      return yield* fail(operation, "unauthenticated", "Invoyer refused the API token.");
    }
    if (response.status === 404) {
      return yield* fail(operation, "not-found", "Invoyer has nothing at that address.");
    }
    return yield* fail(operation, "failed", `Invoyer returned HTTP ${response.status}.`);
  });

  /** One GET, decoded whole. A 401 is final: nothing retries it. */
  const fetchJson = Effect.fn("InvoyerApi.fetchJson")(function* <S extends Schema.Top>(
    operation: string,
    schema: S,
    path: string,
    options: {
      readonly credential?: IssueTrackerCredential | undefined;
      readonly page?: number | undefined;
    } = {},
  ): Effect.fn.Return<S["Type"], IssueTrackerError, S["DecodingServices"]> {
    yield* Effect.annotateCurrentSpan({ "invoyer.operation": operation });
    const token =
      options.credential === undefined ? yield* storedToken(operation) : options.credential.token;
    const request = HttpClientRequest.get(`${INVOYER_ORIGIN}${path}`, {
      urlParams: options.page === undefined ? [] : [["page", String(options.page)]],
    }).pipe(
      HttpClientRequest.acceptJson,
      HttpClientRequest.bearerToken(token),
      HttpClientRequest.setHeader("User-Agent", "Resolver"),
    );
    const unreachable = (cause: unknown) =>
      fail(operation, "failed", "Invoyer could not be reached.", { cause });
    // The deadline covers the body too: a server can send its headers and then stall.
    return yield* Effect.gen(function* () {
      const response = yield* httpClient.execute(request).pipe(Effect.mapError(unreachable));
      if (response.status < 200 || response.status >= 300) {
        return yield* refusal(operation, response);
      }
      // A maintenance page is HTML: a parse failure, never a defect.
      return yield* HttpClientResponse.schemaBodyJson(schema)(response).pipe(
        Effect.mapError((cause) =>
          fail(
            operation,
            "failed",
            "Invoyer answered with something this app does not understand.",
            {
              cause,
            },
          ),
        ),
      );
    }).pipe(
      Effect.timeout(REQUEST_TIMEOUT),
      Effect.mapError((error) => (Cause.isTimeoutError(error) ? unreachable(error) : error)),
    );
  });

  /** The `data` of a `{ data }` answer; an empty one is not-found. */
  const get = Effect.fn("InvoyerApi.get")(function* <S extends Schema.Top>(
    operation: string,
    schema: S,
    path: string,
    credential?: IssueTrackerCredential,
  ): Effect.fn.Return<S["Type"], IssueTrackerError, S["DecodingServices"]> {
    const body = yield* fetchJson(operation, Schema.Struct({ data: Schema.Unknown }), path, {
      credential,
    });
    if (isEmpty(body.data)) {
      return yield* fail(operation, "not-found", "Invoyer has nothing at that address.");
    }
    return yield* Schema.decodeUnknownEffect(schema)(body.data).pipe(
      Effect.mapError((cause) =>
        fail(operation, "failed", "Invoyer returned an unexpected body.", { cause }),
      ),
    );
  });

  /** Id and date are read on their own: a row that cannot be shown still has its place and id. */
  const readComment = Effect.fnUntraced(function* (
    raw: unknown,
    standIn: number,
    task: string,
  ): Effect.fn.Return<InvoyerComment> {
    const row: { readonly id?: unknown; readonly created_at?: unknown } =
      typeof raw === "object" && raw !== null ? raw : {};
    const id = commentId(row.id) ?? standIn;
    const createdAt = typeof row.created_at === "string" ? row.created_at : "";
    const decoded = decodeComment(raw);
    if (Result.isFailure(decoded)) {
      // Paths only: an issue's message can quote the comment.
      yield* Effect.logWarning("Invoyer comment not readable", {
        task,
        id,
        fields: fieldPaths(decoded.failure).issues.map((issue) => issue.path?.join(".") ?? ""),
      });
      return { id, createdAt, content: null };
    }
    const { author, body, is_internal } = decoded.success;
    return {
      id,
      createdAt,
      content: {
        body: body ?? "",
        authorName: author?.name ?? null,
        internal: Boolean(is_internal),
      },
    };
  });

  return InvoyerApi.of({
    getTask: Effect.fn("InvoyerApi.getTask")(function* (code) {
      const task = yield* normalizeTaskCode(code);
      return yield* get("getTask", Ticket, `/api/tasks/${task}`);
    }),
    getComments: Effect.fn("InvoyerApi.getComments")(function* (code, page) {
      const task = yield* normalizeTaskCode(code);
      const answer = yield* fetchJson("getComments", CommentsPage, `/api/tasks/${task}/comments`, {
        page,
      });
      const { current_page, last_page, total } = answer.meta;
      return {
        comments: yield* Effect.forEach(answer.data, (raw, index) =>
          readComment(raw, -(page * 1_000 + index), task),
        ),
        nextPage: current_page < last_page ? current_page + 1 : null,
        total,
      };
    }),
    listSchedule: Effect.fn("InvoyerApi.listSchedule")(function* (date) {
      if (!/^\d{4}-\d{2}-\d{2}$/u.test(date)) {
        return yield* fail("listSchedule", "failed", `"${date}" is not a date.`);
      }
      const schedule = yield* get("listSchedule", Schedule, `/api/v1/schedule/${date}`);
      return schedule.tickets;
    }),
    listProjects: Effect.fn("InvoyerApi.listProjects")(function* (credential) {
      return yield* get("listProjects", Schema.Array(Project), "/api/projects", credential);
    }),
    getProjectUuid: Effect.fn("InvoyerApi.getProjectUuid")(function* (projectId) {
      const project = yield* get(
        "getProjectUuid",
        Schema.Struct({ uuid: Schema.String }),
        `/api/projects/${projectId}`,
      );
      return project.uuid;
    }),
    listRepositories: Effect.fn("InvoyerApi.listRepositories")(function* (projectId) {
      const { data } = yield* fetchJson(
        "listRepositories",
        Schema.Struct({ data: Schema.Array(Repository) }),
        `/api/projects/${projectId}/repositories`,
      );
      return data
        .toSorted((left, right) => Number(right.is_primary) - Number(left.is_primary))
        .map(({ clone_url }) => clone_url);
    }),
  });
});

export const layer = Layer.effect(InvoyerApi, make);
