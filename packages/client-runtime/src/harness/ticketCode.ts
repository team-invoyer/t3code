import { isLiveStepChat } from "@t3tools/contracts/harnessSessions";
import { harnessTaskCode } from "@t3tools/contracts/harnessTools";
import { LEADING_SEPARATOR } from "@t3tools/shared/ownerText";

import type { EnvironmentThreadShell } from "../state/models.ts";

type Coded = Pick<EnvironmentThreadShell, "issues">;
type Chat = Pick<EnvironmentThreadShell, "issues" | "lineage">;

/** The client's side of the server's `sessionCodeOf`: a live step runs under a code too. */
function sessionLinkOf(shell: Coded): { readonly code: string; readonly title: string } | null {
  for (const link of shell.issues ?? []) {
    const code = link.tracker === "invoyer" ? harnessTaskCode(link.key) : null;
    if (code !== null) return { code, title: link.title };
  }
  return null;
}
export const sessionCodeOf = (shell: Coded): string | null => sessionLinkOf(shell)?.code ?? null;

/** A session's Invoyer link, the only one of its issues that is its ticket. */
export const ticketLinkOf = (shell: Chat) => (isLiveStepChat(shell) ? null : sessionLinkOf(shell));

/** The client's side of the server's `ticketCodeOf`: the ticket whose own chat this is. */
export const ticketCodeOf = (shell: Chat): string | null => ticketLinkOf(shell)?.code ?? null;

/** `harnessTaskCode`'s pattern, at the start of a title. */
const TITLE_CODE = /^[A-Z]+-\d+(?:-\d+)?\b/;

/** The ticket code a session title starts with, for a session that has no Invoyer link. */
export const codeInTitle = (title: string): string | null => TITLE_CODE.exec(title)?.[0] ?? null;

/** A session title without the ticket code it starts with; INVR-1 starts neither INVR-12 nor INVR-1-3. */
export function titleWithoutCode(title: string, code: string | null): string {
  if (code === null || !title.startsWith(code)) return title;
  const rest = title.slice(code.length);
  return /^(?:\w|-\d)/.test(rest) ? title : rest.replace(LEADING_SEPARATOR, "");
}
