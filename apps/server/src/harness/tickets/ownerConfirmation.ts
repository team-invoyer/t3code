import { AuthAccessWriteScope, type AuthEnvironmentScope } from "@t3tools/contracts/auth";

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

/**
 * In Harness an answer can be the owner's sign-off, so a client connection without the owner's
 * `access:write` may not send `runtime-request.respond`.
 */
export const refusesNonOwnerAnswer = (input: {
  readonly harness: boolean;
  readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
  readonly commandType: string;
}): boolean =>
  input.harness &&
  input.commandType === "runtime-request.respond" &&
  !input.scopes.includes(AuthAccessWriteScope);

/**
 * Where a client's own message is said to come from. In Harness only the owner's connection
 * (`access:write`) sends as web or mobile; another client's words reach the session as the app's,
 * so they lose approval lines and are never stamped as the owner's turn.
 */
export const clientCreationSource = <S extends string>(input: {
  readonly harness: boolean;
  readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
  readonly requested: S | undefined;
}): S | "web" | "server" =>
  input.harness && !input.scopes.includes(AuthAccessWriteScope)
    ? "server"
    : (input.requested ?? "web");
