import {
  type HarnessAskedQuestions,
  HARNESS_QUESTIONS_MAX,
  HARNESS_QUESTIONS_WS_METHODS as M,
  HarnessQuestionsError,
  type HarnessQuestionsListInput,
  HarnessQuestionsRpcs,
} from "@t3tools/contracts/harnessQuestions";
import {
  OrchestrationV2UserInputQuestion,
  ProviderUserInputAnswers,
  RuntimeRequestId,
  ThreadId,
  ThreadIssueLink,
  UserInputAttachments,
} from "@t3tools/contracts";
import { getQuestionAnswerText } from "@t3tools/shared/questionAnswers";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { ticketCodeOf } from "../tickets/sessionRule.ts";

const nullableJson = <S extends Schema.Top>(schema: S) =>
  Schema.NullOr(Schema.fromJsonString(schema));

const Row = Schema.Struct({
  thread_id: ThreadId,
  title: Schema.String,
  issues: nullableJson(Schema.Array(ThreadIssueLink)),
  parent_issues: nullableJson(Schema.Array(ThreadIssueLink)),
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

/** Questions sessions asked the owner, newest first, from every session that was not deleted. */
export const listAskedQuestions = Effect.fn("HarnessQuestions.list")(function* (
  input: HarnessQuestionsListInput,
) {
  const sql = yield* SqlClient.SqlClient;
  const limit = input.limit ?? HARNESS_QUESTIONS_MAX;
  // The thread list goes first: turn items are the largest table, and their index starts with it.
  const threads =
    input.threadId === undefined
      ? sql`SELECT thread_id FROM orchestration_v2_projection_runtime_requests
            WHERE kind = 'user_input'`
      : sql`${input.threadId}`;
  const found = yield* sql`
    SELECT
      item.thread_id AS thread_id,
      thread.title AS title,
      json_extract(thread.payload_json, '$.issues') AS issues,
      json_extract(parent.payload_json, '$.issues') AS parent_issues,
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
      ${
        input.contains === undefined
          ? sql``
          : sql`AND instr(json_extract(item.payload_json, '$.questions'), ${input.contains}) > 0`
      }
    ORDER BY request.created_at DESC, item.ordinal DESC
    LIMIT ${limit + 1}
  `;
  const rows = yield* decodeRows(found.slice(0, limit));
  return {
    truncated: found.length > limit,
    rows: rows.map((row): HarnessAskedQuestions => {
      const answers = answersOf(row);
      return {
        threadId: row.thread_id,
        threadTitle: row.title,
        ticketCode:
          ticketCodeOf({ issues: row.issues ?? [] }) ??
          ticketCodeOf({ issues: row.parent_issues ?? [] }),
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
