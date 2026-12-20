/**
 * Harness project folders (screens G3 Projects, G3b New project, G3c Unlink). A linked Invoyer
 * project works in one folder: an existing repo folder for it, or one the server generates under
 * the root folder. The server lists the folders a project may take; a client only picks one of
 * them back, so no client sends a path of its own except the root itself.
 */
import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";

import { AuthAccessWriteScope, AuthOrchestrationReadScope } from "./auth.ts";

export const HARNESS_PROJECT_WS_METHODS = {
  list: "harnessProjects.list",
  link: "harnessProjects.link",
  unlink: "harnessProjects.unlink",
  setRoot: "harnessProjects.setRoot",
} as const;

export const HARNESS_PROJECT_RPC_SCOPES = {
  [HARNESS_PROJECT_WS_METHODS.list]: AuthOrchestrationReadScope,
  [HARNESS_PROJECT_WS_METHODS.link]: AuthAccessWriteScope,
  [HARNESS_PROJECT_WS_METHODS.unlink]: AuthAccessWriteScope,
  [HARNESS_PROJECT_WS_METHODS.setRoot]: AuthAccessWriteScope,
} as const;

/** `existing`: the folder is already there (a repo folder); otherwise linking creates it. */
export const HarnessProjectFolderChoice = Schema.Struct({
  folder: Schema.String,
  existing: Schema.Boolean,
});
export type HarnessProjectFolderChoice = typeof HarnessProjectFolderChoice.Type;

/**
 * `folder` is the linked folder, or for a project not linked the folder it would get by default.
 * `choices` lists, for a project not linked, the folders it may take, default first; else empty.
 */
export const HarnessProjectRow = Schema.Struct({
  invoyerProjectId: Schema.Number,
  name: Schema.String,
  folder: Schema.String,
  linked: Schema.Boolean,
  runningSessions: Schema.Number,
  choices: Schema.Array(HarnessProjectFolderChoice),
});
export type HarnessProjectRow = typeof HarnessProjectRow.Type;

export const HarnessProjectList = Schema.Struct({
  root: Schema.String,
  projects: Schema.Array(HarnessProjectRow),
});
export type HarnessProjectList = typeof HarnessProjectList.Type;

export const HarnessProjectErrorReason = Schema.Literals([
  "invalid",
  "not-found",
  "not-linked",
  "io",
  "unexpected",
]);
export type HarnessProjectErrorReason = typeof HarnessProjectErrorReason.Type;

export class HarnessProjectError extends Schema.TaggedError<HarnessProjectError>()(
  "HarnessProjectError",
  { operation: Schema.String, reason: HarnessProjectErrorReason, detail: Schema.String },
) {
  override get message(): string {
    return `Project ${this.operation} failed: ${this.detail}`;
  }
}

const ProjectIdInput = Schema.Struct({ invoyerProjectId: Schema.Number });

export const HarnessProjectRpcs = RpcGroup.make(
  Rpc.make(HARNESS_PROJECT_WS_METHODS.list, {
    payload: Schema.Struct({}),
    success: HarnessProjectList,
    error: HarnessProjectError,
  }),
  /** `folder` must be one of the project's `choices`; without it the default is taken. */
  Rpc.make(HARNESS_PROJECT_WS_METHODS.link, {
    payload: Schema.Struct({
      invoyerProjectId: Schema.Number,
      folder: Schema.optional(Schema.String),
    }),
    success: HarnessProjectRow,
    error: HarnessProjectError,
  }),
  /** The G3c confirmation is the client's: this stops the folder's sessions, then unlinks. */
  Rpc.make(HARNESS_PROJECT_WS_METHODS.unlink, {
    payload: ProjectIdInput,
    success: Schema.Struct({ stoppedSessions: Schema.Number }),
    error: HarnessProjectError,
  }),
  /** Absolute, or starting with `~/`. Folders already linked stay where they are. */
  Rpc.make(HARNESS_PROJECT_WS_METHODS.setRoot, {
    payload: Schema.Struct({ root: Schema.String }),
    success: Schema.Struct({ root: Schema.String }),
    error: HarnessProjectError,
  }),
);
