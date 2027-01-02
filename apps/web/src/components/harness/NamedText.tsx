import { ApprovalParts, wholeText } from "~/components/chat/ApprovalText";

/** What others wrote: nothing in it is invisible, and nothing turns the text around it. */
export const NamedText = ({ text }: { readonly text: string }) => (
  <ApprovalParts parts={wholeText(text.replaceAll("\r\n", "\n"))} />
);
