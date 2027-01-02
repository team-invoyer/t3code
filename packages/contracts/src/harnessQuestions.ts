/**
 * Every question a session asked the owner, with the answer given. The Interview tab and the
 * testing runs read this: a client's own copy of a session holds only its latest turns.
 */
import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";

import { AuthOrchestrationReadScope } from "./auth.ts";
import { RuntimeRequestId, ThreadId, TurnItemId } from "./baseSchemas.ts";

export const HARNESS_QUESTIONS_WS_METHODS = {
  list: "harnessQuestions.list",
} as const;

export const HARNESS_QUESTIONS_RPC_SCOPES = {
  [HARNESS_QUESTIONS_WS_METHODS.list]: AuthOrchestrationReadScope,
} as const;

export const HARNESS_QUESTIONS_MAX = 500;

export const HarnessQuestionsListInput = Schema.Struct({
  threadId: Schema.optional(ThreadId),
  /** Only requests with this text in a question: the testing steps, sign-offs and OKs. */
  contains: Schema.optional(Schema.Literals(["smoke-", "test-ok ", "go-live "])),
  limit: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: HARNESS_QUESTIONS_MAX })),
  ),
});
export type HarnessQuestionsListInput = typeof HarnessQuestionsListInput.Type;

export const HarnessAskedQuestions = Schema.Struct({
  threadId: ThreadId,
  threadTitle: Schema.String,
  ticketCode: Schema.NullOr(Schema.String),
  requestId: RuntimeRequestId,
  /** `closed` is a question that went away unanswered: dismissed, interrupted or timed out. */
  status: Schema.Literals(["pending", "answered", "closed"]),
  askedAt: Schema.String,
  questions: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      header: Schema.String,
      question: Schema.String,
      options: Schema.Array(Schema.String),
    }),
  ),
  /** By question id; a question with no key was not answered. Null unless `answered`. */
  answers: Schema.NullOr(Schema.Record(Schema.String, Schema.String)),
  answeredAt: Schema.NullOr(Schema.String),
  /** The chat's tool call with the last picture of Chrome before this testing step was asked. */
  pictureItemId: Schema.optional(TurnItemId),
});
export type HarnessAskedQuestions = typeof HarnessAskedQuestions.Type;

export const HarnessQuestionsList = Schema.Struct({
  /** Newest first. */
  rows: Schema.Array(HarnessAskedQuestions),
  /** Older requests exist beyond the limit. */
  truncated: Schema.Boolean,
});
export type HarnessQuestionsList = typeof HarnessQuestionsList.Type;

export class HarnessQuestionsError extends Schema.TaggedError<HarnessQuestionsError>()(
  "HarnessQuestionsError",
  { detail: Schema.String },
) {
  override get message(): string {
    return `The questions could not be read: ${this.detail}`;
  }
}

export const HarnessQuestionsRpcs = RpcGroup.make(
  Rpc.make(HARNESS_QUESTIONS_WS_METHODS.list, {
    payload: HarnessQuestionsListInput,
    success: HarnessQuestionsList,
    error: HarnessQuestionsError,
  }),
);
