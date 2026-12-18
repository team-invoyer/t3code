import { AuthAccessWriteScope, type AuthEnvironmentScope } from "@t3tools/contracts";

const minted = new WeakSet<object>();

/**
 * Proof that an Invoyer write comes from the owner's click on a paired device. Only the ticket
 * RPC handlers mint one, from the connection's session; agent MCP sessions never hold
 * `access:write`, so an agent path cannot produce one, and a hand-built object is not one.
 */
export interface OwnerConfirmation {
  readonly _tag: "OwnerConfirmation";
  readonly sessionId: string;
}

export function mintOwnerConfirmation(session: {
  readonly sessionId: string;
  readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
}): OwnerConfirmation | null {
  if (!session.scopes.includes(AuthAccessWriteScope)) return null;
  const confirmation: OwnerConfirmation = Object.freeze({
    _tag: "OwnerConfirmation",
    sessionId: session.sessionId,
  });
  minted.add(confirmation);
  return confirmation;
}

export const isOwnerConfirmation = (value: unknown): value is OwnerConfirmation =>
  typeof value === "object" && value !== null && minted.has(value);
