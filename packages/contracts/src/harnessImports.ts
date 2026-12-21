import * as Schema from "effect/Schema";

/** Harness runs every session under an Invoyer task code, and an imported session has none. */
export class AgentSessionImportRefusedError extends Schema.TaggedError<AgentSessionImportRefusedError>()(
  "AgentSessionImportRefusedError",
  {},
) {
  override get message(): string {
    return "Resolver does not import sessions: an imported session has no Invoyer task code. Start a new session under a task code instead.";
  }
}
