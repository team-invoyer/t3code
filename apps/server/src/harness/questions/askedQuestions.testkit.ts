import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import {
  EventId,
  NodeId,
  ProjectId,
  type RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { ChatAttachmentId } from "@t3tools/contracts/chatAttachment";
import type { OrchestrationV2RuntimeRequest } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import { invoyerIssueLink } from "../tickets/sessionRule.ts";

export const layerStore = ProjectionStore.layer.pipe(
  Layer.provide(NodeCrypto.layerDigest),
  Layer.provideMerge(SqlitePersistence.layerMemory),
);

export const driver = ProviderDriverKind.make("claudeAgent");
export const providerInstanceId = ProviderInstanceId.make("claudeAgent");
export const modelSelection = { instanceId: providerInstanceId, model: "claude-opus-5-6" };
const projectId = ProjectId.make("project:questions");
export const at = (minute: number) =>
  DateTime.makeUnsafe(`2026-12-22T10:${String(minute).padStart(2, "0")}:00.000Z`);
export const iso = (minute: number) => DateTime.formatIso(at(minute));

export const seedThread = Effect.fnUntraced(function* (
  id: string,
  input: { ticket?: string; parent?: string; archived?: true; deleted?: true } = {},
) {
  const threadId = ThreadId.make(id);
  const parentThreadId = input.parent === undefined ? null : ThreadId.make(input.parent);
  yield* (yield* ProjectionStore.ProjectionStoreV2).apply({
    id: EventId.make(`event:thread:${id}`),
    type: "thread.created",
    threadId,
    occurredAt: at(0),
    payload: {
      createdBy: "user",
      creationSource: "web",
      id: threadId,
      projectId,
      title: `Title of ${id}`,
      providerInstanceId,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: null,
      ...(input.ticket === undefined
        ? {}
        : {
            issues: [
              invoyerIssueLink({
                code: input.ticket,
                projectId,
                createdBy: "user",
                linkedAt: iso(0),
              }),
            ],
          }),
      lineage: {
        parentThreadId,
        relationshipToParent: parentThreadId === null ? null : "subagent",
        rootThreadId: parentThreadId ?? threadId,
      },
      forkedFrom: null,
      createdAt: at(0),
      updatedAt: at(0),
      archivedAt: input.archived ? at(50) : null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      deletedAt: input.deleted ? at(50) : null,
    },
  });
});

export const question = (id: string, text: string) => ({
  id,
  header: "Step",
  question: text,
  options: [
    { label: "Pass", description: "It works" },
    { label: "Feedback", description: "It does not" },
  ],
});

export const seedQuestion = Effect.fnUntraced(function* (
  thread: string,
  minute: number,
  questions: ReadonlyArray<ReturnType<typeof question>>,
  outcome: Partial<OrchestrationV2RuntimeRequest> & {
    readonly status: OrchestrationV2RuntimeRequest["status"];
  },
  input: { readonly runId?: RunId; readonly file?: string } = {},
) {
  const store = yield* ProjectionStore.ProjectionStoreV2;
  const threadId = ThreadId.make(thread);
  const nodeId = NodeId.make(`node:${thread}:${minute}`);
  const requestId = RuntimeRequestId.make(`request:${thread}:${minute}`);
  yield* store.apply({
    id: EventId.make(`event:${requestId}`),
    type: "runtime-request.updated",
    threadId,
    nodeId,
    occurredAt: at(minute),
    payload: {
      id: requestId,
      nodeId,
      providerTurnId: null,
      nativeRequestRef: null,
      kind: "user_input",
      responseCapability: { type: "message" },
      createdAt: at(minute),
      resolvedAt: outcome.status === "pending" ? null : at(minute + 1),
      ...outcome,
    },
  });
  yield* store.apply({
    id: EventId.make(`event:item:${requestId}`),
    type: "turn-item.updated",
    threadId,
    nodeId,
    driver,
    occurredAt: at(minute),
    payload: {
      id: TurnItemId.make(`item:${requestId}`),
      threadId,
      runId: input.runId ?? null,
      nodeId,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: minute,
      status: outcome.status === "pending" ? "running" : "completed",
      title: null,
      startedAt: at(minute),
      completedAt: null,
      updatedAt: at(minute),
      type: "user_input_request",
      requestId,
      questions,
      ...(input.file === undefined
        ? {}
        : {
            questionAnswer: {
              requestId,
              answers: outcome.answers ?? {},
              attachmentsByQuestionId: {
                [questions[0]!.id]: [
                  {
                    type: "image",
                    id: ChatAttachmentId.make("shot"),
                    name: input.file,
                    mimeType: "image/png",
                    sizeBytes: 1,
                  },
                ],
              },
            },
          }),
    },
  });
});
