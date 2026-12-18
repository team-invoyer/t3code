import { IssueTrackerKind } from "@t3tools/contracts";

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

export const issueUrl = (code: string) => `${INVOYER_ORIGIN}/tasks/${code}`;

/** `https://invoyer.cloud/tasks/<CODE>`, the address `issueUrl` writes. */
export function parseInvoyerIssueUrl(url: URL) {
  if (url.protocol !== "https:" || url.host.toLowerCase() !== INVOYER_HOST) return null;
  const [, resource, raw, ...rest] = url.pathname.split("/");
  if (resource !== "tasks" || raw === undefined || rest.length > 0) return null;
  const key = taskCode(raw);
  return key === null
    ? null
    : { host: INVOYER_HOST, workspace: INVOYER_HOST, scope: TODAY_SCOPE, key };
}
