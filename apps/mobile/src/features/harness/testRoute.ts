import { harnessTaskCode } from "@t3tools/contracts/harnessTools";

export type TestLink = {
  readonly environmentId: string;
  readonly ticket: string;
  /** The chat to show once the ticket has no test any more. */
  readonly threadId?: string;
};

/** For the widgets, which can only open an address. Its ticket shows on the page: no other text may. */
export const testLinking = {
  path: "tests/:environmentId/:ticket",
  parse: { ticket: (raw: string) => harnessTaskCode(raw) ?? "" },
};

export const testPath = ({ environmentId, ticket, threadId }: TestLink) =>
  `tests/${encodeURIComponent(environmentId)}/${encodeURIComponent(ticket)}${
    threadId === undefined ? "" : `?threadId=${encodeURIComponent(threadId)}`
  }`;

/** What the page of a test shows; "none" once its computer says that there is no such test. */
export function testShown(input: {
  readonly found: boolean;
  /** Undefined for a computer that is not known: removed, or the app has only just started. */
  readonly connected: boolean | undefined;
  readonly read: boolean;
  readonly old: boolean;
}): "test" | "away" | "reading" | "none" | "unknown" {
  if (input.found) return "test";
  if (input.connected === undefined) return "unknown";
  if (!input.connected) return "away";
  return input.read && !input.old ? "none" : "reading";
}
