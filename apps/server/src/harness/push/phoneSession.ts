import { AuthAccessWriteScope, AuthEnvironmentScopes } from "@t3tools/contracts/auth";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { HarnessStateError } from "../units/jsonState.ts";

const Row = Schema.Struct({
  id: Schema.String,
  scopes: Schema.fromJsonString(AuthEnvironmentScopes),
  lastConnectedAt: Schema.NullOr(Schema.String),
});
const decodeRows = Schema.decodeUnknownEffect(Schema.Array(Row));

/**
 * When the phone of this session was last connected, or null once the owner took its right to their
 * alerts back: revoked, or paired anew with fewer rights. One that only ran out ends nothing: over
 * T3 Connect it lasts an hour, and the phone may be in a pocket.
 */
export const phoneSession = Effect.fn("HarnessPush.phoneSession")(
  function* (sessionId: string) {
    const sql = yield* SqlClient.SqlClient;
    // The same phone holds the same key, whatever session it has: its newest one says what it may.
    const rows = yield* sql`
    SELECT
      session_id AS "id",
      scopes,
      last_connected_at AS "lastConnectedAt"
    FROM auth_sessions
    WHERE revoked_at IS NULL
      AND (session_id = ${sessionId} OR proof_key_thumbprint = (
        SELECT proof_key_thumbprint FROM auth_sessions WHERE session_id = ${sessionId}
      ))
    ORDER BY issued_at DESC
  `.pipe(Effect.flatMap(decodeRows));
    const own = rows.find(({ id }) => id === sessionId);
    if (own === undefined || !rows[0]!.scopes.includes(AuthAccessWriteScope)) return null;
    const { lastConnectedAt } = own;
    return { lastSeen: lastConnectedAt === null ? null : Date.parse(lastConnectedAt) };
  },
  Effect.mapError(
    ({ message }) =>
      new HarnessStateError({ file: "auth_sessions", operation: "read", detail: message }),
  ),
);
