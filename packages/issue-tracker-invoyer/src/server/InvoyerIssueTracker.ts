/**
 * Invoyer as a read-only issue tracker. A scope is an Invoyer project id, or `today` for the
 * owner's plan across every project; an issue key is a task code (`INVR-595`). A task's state is
 * its internal stage. Nothing here writes: every write capability is off and no write method
 * exists, because Invoyer writes wait for the owner's click in the server's ticket service.
 */
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type {
  IssueActor,
  IssueCapabilities,
  IssueComment,
  IssueState,
  IssueViewerPermissions,
  StandaloneIssueTrackerDescriptor,
} from "@t3tools/contracts/issue";
import type {
  StandaloneIssueTrackerApi,
  TrackerIssueSummary,
} from "@t3tools/source-control-core/server/IssueTracker";

import { INVOYER_HOST, issueUrl, taskCode, TODAY_SCOPE } from "../shared/issueUrl.ts";
import * as InvoyerApi from "./InvoyerApi.ts";

const DESCRIPTOR: StandaloneIssueTrackerDescriptor = {
  tracker: InvoyerApi.KIND,
  displayName: "Invoyer",
  host: INVOYER_HOST,
  scopeNoun: "project",
  credential: { label: "API token", helpUrl: null },
};

const CAPABILITIES: IssueCapabilities = {
  create: false,
  edit: false,
  comment: false,
  labels: false,
  assignees: false,
  reactions: false,
  templates: false,
  linkedPullRequests: false,
  events: false,
  search: false,
  internalComments: false,
};

const READ_ONLY: IssueViewerPermissions = {
  setState: false,
  comment: false,
  edit: false,
  labels: false,
  assignees: false,
};

/** Invoyer's internal stages 1–13, in workflow order. */
const STAGES = [
  "Not started",
  "Scoped",
  "Spec approved",
  "Plan created",
  "UI approved",
  "In development",
  "Ready for testing",
  "In testing",
  "Accepted",
  "Ready for shipping",
  "Shipped",
  "Verified live",
  "Blocked",
];
const VERIFIED_LIVE = 12;

const stageName = (stage: number) => STAGES[stage - 1] ?? `Stage ${stage}`;

const toState = (stage: number): IssueState => ({
  category: stage === VERIFIED_LIVE ? "closed" : "open",
  name: stageName(stage),
});

const STATES: ReadonlyArray<IssueState> = STAGES.map((_, index) => toState(index + 1));

type TicketFields = Pick<
  InvoyerApi.InvoyerTicket,
  "title" | "internal_stage" | "created_at" | "updated_at" | "deeplink" | "url"
>;

function toSummary(code: string, ticket: TicketFields, commentCount = 0): TrackerIssueSummary {
  return {
    key: code,
    displayKey: code,
    title: ticket.title.trim() || code,
    url: issueUrl(ticket),
    author: null,
    state: toState(ticket.internal_stage),
    createdAt: ticket.created_at,
    updatedAt: ticket.updated_at,
    closedAt: ticket.internal_stage === VERIFIED_LIVE ? ticket.updated_at : null,
    assignees: [],
    labels: [],
    commentCount,
  };
}

function toActor(name: string | null | undefined): IssueActor | null {
  const login = name?.trim();
  return login ? { login, name: login, avatarUrl: null } : null;
}

const toComment = ({ id, createdAt, content }: InvoyerApi.InvoyerComment): IssueComment => ({
  id: String(id),
  author: toActor(content?.authorName),
  body: content?.body ?? "This comment can't be shown. Open it in Invoyer.",
  createdAt,
  url: null,
  ...(content?.internal ? { internal: true } : {}),
});

const offset = (cursor: string | undefined) =>
  cursor !== undefined && /^\d+$/u.test(cursor) ? Number(cursor) : 0;
/** A comments cursor is the next Invoyer page number. */
const pageOf = (cursor: string) => (/^[1-9]\d{0,5}$/u.test(cursor) ? Number(cursor) : 1);

/** The owner's day: Invoyer plans by local date, not UTC. */
const today = DateTime.now.pipe(
  Effect.map((now) => DateTime.formatIsoDate(DateTime.setZone(now, DateTime.zoneMakeLocal()))),
);

export const make: Effect.Effect<StandaloneIssueTrackerApi, never, InvoyerApi.InvoyerApi> =
  Effect.gen(function* () {
    const invoyer = yield* InvoyerApi.InvoyerApi;

    const api: StandaloneIssueTrackerApi = {
      kind: InvoyerApi.KIND,
      capabilities: CAPABILITIES,
      standalone: DESCRIPTOR,
      // Invoyer's links name a task by number (`/t/42`), not by its code.
      parseIssueUrl: () => null,

      probeCredential: (credential) =>
        invoyer.listProjects(credential).pipe(
          Effect.map((projects) => ({
            account: "Invoyer",
            workspace: INVOYER_HOST,
            scopes: [
              { key: TODAY_SCOPE, name: "Today's plan" },
              ...projects.flatMap((project) =>
                project.name.trim() ? [{ key: String(project.id), name: project.name.trim() }] : [],
              ),
            ],
          })),
        ),

      // Invoyer has one owner; the token is theirs.
      getViewer: () => invoyer.listProjects().pipe(Effect.as("owner")),

      listIssues: Effect.fn("InvoyerIssueTracker.listIssues")(function* (input) {
        const date = yield* today;
        const planned = yield* invoyer.listSchedule(date);
        const scope = input.scope.trim();
        const items = planned
          .flatMap((row) => {
            const code = row.ticket.ticket_id === null ? null : taskCode(row.ticket.ticket_id);
            if (code === null) return [];
            if (scope !== TODAY_SCOPE && String(row.ticket.project?.id) !== scope) return [];
            const summary = toSummary(code, row.ticket);
            return input.state === "all" || summary.state.category === input.state ? [summary] : [];
          })
          .toSorted((a, b) => {
            const at = (summary: TrackerIssueSummary) =>
              Date.parse(input.sort === "created" ? summary.createdAt : summary.updatedAt);
            return at(b) - at(a);
          });
        const start = offset(input.cursor);
        const end = start + input.limit;
        return {
          items: items.slice(start, end),
          nextCursor: end < items.length ? String(end) : null,
        };
      }),

      getIssue: Effect.fn("InvoyerIssueTracker.getIssue")(function* (input) {
        const code = yield* InvoyerApi.normalizeTaskCode(input.key);
        const [ticket, comments] = yield* Effect.all(
          [invoyer.getTask(code), invoyer.getComments(code, 1)],
          { concurrency: 2 },
        );
        return {
          ...toSummary(code, ticket, comments.total),
          body: ticket.scope ?? "",
          viewer: null,
          viewerPermissions: READ_ONLY,
          states: STATES,
          comments: comments.comments.map(toComment),
          commentsCursor: comments.nextPage === null ? null : String(comments.nextPage),
          events: [],
          linkedPullRequests: [],
        };
      }),

      getComments: Effect.fn("InvoyerIssueTracker.getComments")(function* (input) {
        const page = yield* invoyer.getComments(input.key, pageOf(input.cursor));
        return {
          comments: page.comments.map(toComment),
          nextCursor: page.nextPage === null ? null : String(page.nextPage),
        };
      }),
    };
    return api;
  });
