import {
  type HarnessAskedQuestions,
  HARNESS_QUESTIONS_MAX,
  HARNESS_QUESTIONS_WS_METHODS as M,
  HarnessQuestionsError,
  type HarnessQuestionsListInput,
  HarnessQuestionsRpcs,
} from "@t3tools/contracts/harnessQuestions";
import { RunId, RuntimeRequestId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import { ThreadIssueLink } from "@t3tools/contracts/issue";
import { OrchestrationV2UserInputQuestion } from "@t3tools/contracts/orchestrationV2";
import { ProviderUserInputAnswers, UserInputAttachments } from "@t3tools/contracts/providerPolicy";
import { getQuestionAnswerText } from "@t3tools/shared/questionAnswers";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { smokeStep } from "../accounts/rollover.ts";
import { ticketCodeOf } from "../tickets/sessionRule.ts";

const nullableJson = <S extends Schema.Top>(schema: S) =>
  Schema.NullOr(Schema.fromJsonString(schema));

const Row = Schema.Struct({
  thread_id: ThreadId,
  run_id: Schema.NullOr(RunId),
  ordinal: Schema.Int,
  title: Schema.String,
  issues: nullableJson(Schema.Array(ThreadIssueLink)),
  parent_issues: nullableJson(Schema.Array(ThreadIssueLink)),
  root_id: Schema.String,
  request_id: RuntimeRequestId,
  status: Schema.String,
  decision: Schema.NullOr(Schema.String),
  asked_at: Schema.String,
  resolved_at: Schema.NullOr(Schema.String),
  questions: Schema.fromJsonString(Schema.Array(OrchestrationV2UserInputQuestion)),
  answers: nullableJson(ProviderUserInputAnswers),
  files: nullableJson(UserInputAttachments),
});
const decodeRows = Schema.decodeUnknownEffect(Schema.Array(Row));

/** The owner's answers by question id. Agents key them by question id or by its text. */
function answersOf(row: typeof Row.Type): Record<string, string> | null {
  // Dismissing a question resolves its request as cancelled, with no answers.
  if (row.status !== "resolved" || row.decision === "cancel" || row.decision === "decline")
    return null;
  const answers: Record<string, string> = {};
  for (const question of row.questions) {
    const key = [question.id, question.question].find((candidate) =>
      Object.hasOwn(row.answers ?? {}, candidate),
    );
    const files = (row.files?.[question.id] ?? []).map((file) => file.name).join(", ");
    if (key === undefined && files === "") continue;
    answers[question.id] =
      (key === undefined ? "" : getQuestionAnswerText(row.answers![key], question)) || files;
  }
  return Object.keys(answers).length === 0 ? null : answers;
}

const CHROME = "mcp__claude-in-chrome__";
const PICTURE_TOOLS = [`${CHROME}computer`, `${CHROME}browser_batch`];

const encodeWindows = Schema.encodeSync(
  Schema.fromJsonString(
    Schema.Array(
      Schema.Struct({
        requestId: RuntimeRequestId,
        runId: Schema.NullOr(RunId),
        after: Schema.Int,
        before: Schema.Int,
      }),
    ),
  ),
);

/**
 * The item with the last picture of Chrome before each testing step in `rows` (newest first), by
 * request. A step's own pictures lie between the step asked before it in its turn and itself.
 */
const stepPictures = Effect.fn("HarnessQuestions.stepPictures")(function* (
  threadId: ThreadId,
  rows: ReadonlyArray<typeof Row.Type>,
  truncated: boolean,
) {
  const steps = rows.filter(
    (row) =>
      row.run_id !== null && row.questions.some(({ question }) => smokeStep(question) !== null),
  );
  // Turns of a session never overlap, so only the oldest listed one can miss an earlier step.
  const cutRun = truncated ? rows.at(-1)?.run_id : null;
  const windows = steps.flatMap((step, index) => {
    const previous = steps.slice(index + 1).find((other) => other.run_id === step.run_id);
    if (previous === undefined && step.run_id === cutRun) return [];
    return [
      {
        requestId: step.request_id,
        runId: step.run_id,
        after: previous?.ordinal ?? -1,
        before: step.ordinal,
      },
    ];
  });
  if (windows.length === 0) return new Map<string, TurnItemId>();
  const sql = yield* SqlClient.SqlClient;
  // Pictures are large: the text searches pass most items by without parsing them.
  const found = yield* sql<{ readonly request_id: string; readonly item_id: string | null }>`
    SELECT json_extract(step.value, '$.requestId') AS request_id, (
      SELECT shot.turn_item_id
      FROM orchestration_v2_projection_turn_items AS shot
        INDEXED BY orchestration_v2_projection_turn_items_run_ordinal_idx
      WHERE shot.run_id = json_extract(step.value, '$.runId')
        AND shot.thread_id = ${threadId}
        AND shot.ordinal > json_extract(step.value, '$.after')
        AND shot.ordinal < json_extract(step.value, '$.before')
        AND shot.type = 'dynamic_tool'
        AND shot.status = 'completed'
        AND instr(shot.payload_json, '"type":"image"') > 0
        AND CASE WHEN instr(shot.payload_json, ${CHROME}) > 0 AND json_valid(shot.payload_json)
          THEN json_extract(shot.payload_json, '$.toolName') IN ${sql.in(PICTURE_TOOLS)}
          ELSE 0 END
      ORDER BY shot.ordinal DESC
      LIMIT 1
    ) AS item_id
    FROM json_each(${encodeWindows(windows)}) AS step
  `;
  return new Map(
    found.flatMap(({ request_id, item_id }) =>
      item_id === null ? [] : [[request_id, TurnItemId.make(item_id)] as const],
    ),
  );
});

/** Questions sessions asked the owner, newest first, from every session that was not deleted. */
export const listAskedQuestions = Effect.fn("HarnessQuestions.list")(function* (
  input: Omit<HarnessQuestionsListInput, "contains"> & {
    /** Only requests with one of these texts in a question. */
    readonly contains?: string | ReadonlyArray<string> | undefined;
    readonly pending?: true;
    readonly requestId?: RuntimeRequestId;
  },
) {
  const sql = yield* SqlClient.SqlClient;
  const { pending, requestId } = input;
  const contains = input.contains === undefined ? [] : [input.contains].flat();
  const limit = input.limit ?? HARNESS_QUESTIONS_MAX;
  // The thread list goes first: turn items are the largest table, and their index starts with it.
  const threads =
    input.threadId === undefined
      ? sql`SELECT thread_id FROM orchestration_v2_projection_runtime_requests
            WHERE kind = 'user_input'
              ${pending === undefined ? sql`` : sql`AND status = 'pending'`}
              ${requestId === undefined ? sql`` : sql`AND runtime_request_id = ${requestId}`}`
      : sql`${input.threadId}`;
  const found = yield* sql`
    SELECT
      item.thread_id AS thread_id,
      item.run_id AS run_id,
      item.ordinal AS ordinal,
      thread.title AS title,
      json_extract(thread.payload_json, '$.issues') AS issues,
      json_extract(parent.payload_json, '$.issues') AS parent_issues,
      COALESCE(json_extract(thread.payload_json, '$.lineage.rootThreadId'), thread.thread_id)
        AS root_id,
      request.runtime_request_id AS request_id,
      request.status AS status,
      json_extract(request.payload_json, '$.decision') AS decision,
      request.created_at AS asked_at,
      request.resolved_at AS resolved_at,
      json_extract(item.payload_json, '$.questions') AS questions,
      json_extract(request.payload_json, '$.answers') AS answers,
      json_extract(item.payload_json, '$.questionAnswer.attachmentsByQuestionId') AS files
    FROM orchestration_v2_projection_turn_items AS item
      INDEXED BY orchestration_v2_projection_turn_items_thread_type_idx
    JOIN orchestration_v2_projection_runtime_requests AS request
      ON request.runtime_request_id = json_extract(item.payload_json, '$.requestId')
      AND request.kind = 'user_input'
    JOIN orchestration_v2_projection_threads AS thread
      ON thread.thread_id = item.thread_id AND thread.deleted_at IS NULL
    LEFT JOIN orchestration_v2_projection_threads AS parent
      ON parent.thread_id = json_extract(thread.payload_json, '$.lineage.parentThreadId')
    LEFT JOIN orchestration_v2_projection_runs AS run ON run.run_id = item.run_id
    WHERE item.thread_id IN (${threads})
      AND item.type = 'user_input_request'
      AND (run.status IS NULL OR run.status <> 'rolled_back')
      ${pending === undefined ? sql`` : sql`AND request.status = 'pending'`}
      ${requestId === undefined ? sql`` : sql`AND request.runtime_request_id = ${requestId}`}
      ${
        contains.length === 0
          ? sql``
          : sql`AND ${sql.or(
              contains.map(
                (text) => sql`instr(json_extract(item.payload_json, '$.questions'), ${text}) > 0`,
              ),
            )}`
      }
    ORDER BY request.created_at DESC, item.ordinal DESC
    LIMIT ${limit + 1}
  `;
  const rows = yield* decodeRows(found.slice(0, limit));
  const truncated = found.length > limit;
  // A filter may leave out the step before one, and with it where that one's pictures begin.
  const pictures =
    input.threadId === undefined || input.contains !== undefined
      ? null
      : yield* stepPictures(input.threadId, rows, truncated);
  return {
    truncated,
    rows: rows.map((row): HarnessAskedQuestions => {
      const answers = answersOf(row);
      const pictureItemId = pictures?.get(row.request_id);
      const lineage = { rootThreadId: row.root_id };
      return {
        threadId: row.thread_id,
        threadTitle: row.title,
        ticketCode:
          ticketCodeOf({ issues: row.issues ?? [], lineage }) ??
          ticketCodeOf({ issues: row.parent_issues ?? [], lineage }),
        requestId: row.request_id,
        status: row.status === "pending" ? "pending" : answers === null ? "closed" : "answered",
        askedAt: row.asked_at,
        questions: row.questions.map((question) => ({
          id: question.id,
          header: question.header,
          question: question.question,
          options: question.options.map((option) => option.label),
        })),
        answers,
        answeredAt: answers === null ? null : row.resolved_at,
        ...(pictureItemId === undefined ? {} : { pictureItemId }),
      };
    }),
  };
});

export const harnessQuestionsRpcHandlers = HarnessQuestionsRpcs.toLayer(
  Effect.succeed({
    [M.list]: (input) =>
      listAskedQuestions(input).pipe(
        Effect.mapError((cause) => new HarnessQuestionsError({ detail: cause.message })),
      ),
  }),
);
