import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { HarnessChatStep, HarnessNextStep } from "@t3tools/contracts/harnessSessions";

import type { EnvironmentThreadShell } from "../state/models.ts";
import { type ChatSteps, keyOf } from "./nextSteps.ts";

/** For this folder's tests: a chat's step, all steps, and a chat, on the computer `env-a`. */
export const chatStep = (
  threadId: string,
  step: HarnessNextStep,
  rest: Partial<Omit<HarnessChatStep, "threadId" | "step">> = {},
): HarnessChatStep => ({
  threadId,
  since: "2026-12-22T09:00:00.000Z",
  asideUntil: null,
  ...rest,
  step,
});

export const chatStepMap = (
  chats: ReadonlyArray<HarnessChatStep>,
  environmentId = "env-a",
): ChatSteps =>
  new Map(
    chats.map((chat) => [
      keyOf({
        environmentId: EnvironmentId.make(environmentId),
        id: ThreadId.make(chat.threadId),
      }),
      chat,
    ]),
  );

export const chatShell = (
  id: string,
  overrides: Partial<EnvironmentThreadShell> = {},
): EnvironmentThreadShell =>
  ({
    id: ThreadId.make(id),
    environmentId: EnvironmentId.make("env-a"),
    projectId: ProjectId.make("project-1"),
    title: id,
    createdAt: "2026-12-22T09:00:00.000Z",
    updatedAt: "2026-12-22T09:00:00.000Z",
    archivedAt: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    pendingSubagentRequest: null,
    pendingBackgroundTasks: [],
    runtime: null,
    latestRun: null,
    lineage: { rootThreadId: ThreadId.make(id), parentThreadId: null, relationshipToParent: null },
    source: { creationSource: "web" },
    ...overrides,
  }) as EnvironmentThreadShell;

/** A chat that `parent` delegated. */
export const subSession = (
  id: string,
  parent: string,
  overrides: Partial<EnvironmentThreadShell> = {},
): EnvironmentThreadShell =>
  chatShell(id, {
    lineage: {
      rootThreadId: ThreadId.make(parent),
      parentThreadId: ThreadId.make(parent),
      relationshipToParent: "subagent",
    },
    source: { creationSource: "mcp" } as EnvironmentThreadShell["source"],
    ...overrides,
  });
