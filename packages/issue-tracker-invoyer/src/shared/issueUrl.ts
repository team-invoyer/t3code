import { IssueTrackerKind } from "@t3tools/contracts/issue";

export const INVOYER_KIND = IssueTrackerKind.make("invoyer");
export const INVOYER_HOST = "invoyer.cloud";
export const INVOYER_ORIGIN = `https://${INVOYER_HOST}`;
/** Today's plan across every Invoyer project; any other scope is a project id. */
export const TODAY_SCOPE = "today";

const TASK_CODE = /^([A-Z]+)-\d+(?:-\d+)?$/;

/** Trimmed and upper-cased, or null when it is not a task code and must not reach a URL. */
export function taskCode(raw: string): string | null {
  const code = raw.trim().toUpperCase();
  return TASK_CODE.test(code) ? code : null;
}

/**
 * The task's own https link, else the bare origin: the tracker port needs a URL, and Invoyer
 * gives schedule rows only an `invoyer://` app deeplink. Never a guessed path.
 */
export function issueUrl(links: {
  readonly deeplink?: string | null | undefined;
  readonly url?: string | null | undefined;
}): string {
  const link = [links.deeplink, links.url]
    .map((candidate) => candidate?.trim() ?? "")
    .find((candidate) => candidate.startsWith(`${INVOYER_ORIGIN}/`));
  return link ?? `${INVOYER_ORIGIN}/`;
}
