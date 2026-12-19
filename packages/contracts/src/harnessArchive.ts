/**
 * Old Harness sessions, imported once into a read-only archive (U20). View only: there is no
 * write, edit or restore. Pages are bounded so a large archive never floods the socket.
 */
import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";

import { AuthAccessReadScope } from "./auth.ts";

export const HARNESS_ARCHIVE_WS_METHODS = {
  list: "harnessArchive.list",
} as const;

export const HARNESS_ARCHIVE_RPC_SCOPES = {
  [HARNESS_ARCHIVE_WS_METHODS.list]: AuthAccessReadScope,
} as const;

export const HARNESS_ARCHIVE_PAGE_MAX = 100;

export const HarnessArchiveListInput = Schema.Struct({
  /** The last `oldId` of the previous page; null for the first page. */
  cursor: Schema.NullOr(Schema.Int),
  limit: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: HARNESS_ARCHIVE_PAGE_MAX })),
});
export type HarnessArchiveListInput = typeof HarnessArchiveListInput.Type;

export const HarnessArchivedSession = Schema.Struct({
  oldId: Schema.Int,
  ticketCode: Schema.NullOr(Schema.String),
  title: Schema.String,
  state: Schema.Int,
  createdAt: Schema.NullOr(Schema.String),
});
export type HarnessArchivedSession = typeof HarnessArchivedSession.Type;

export const HarnessArchivePage = Schema.Struct({
  sessions: Schema.Array(HarnessArchivedSession),
  nextCursor: Schema.NullOr(Schema.Int),
  total: Schema.Int,
});
export type HarnessArchivePage = typeof HarnessArchivePage.Type;

export class HarnessArchiveError extends Schema.TaggedError<HarnessArchiveError>()(
  "HarnessArchiveError",
  { detail: Schema.String },
) {
  override get message(): string {
    return `The old Harness archive could not be read: ${this.detail}`;
  }
}

export const HarnessArchiveRpcs = RpcGroup.make(
  Rpc.make(HARNESS_ARCHIVE_WS_METHODS.list, {
    payload: HarnessArchiveListInput,
    success: HarnessArchivePage,
    error: HarnessArchiveError,
  }),
);
