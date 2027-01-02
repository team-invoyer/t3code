import { approvalTextParts } from "@t3tools/client-runtime/state/thread-requests";

import { ApprovalTextParts } from "../threads/PendingApprovalCard";

const NO_LIMIT = {
  length: Number.POSITIVE_INFINITY,
  namedRuns: Number.POSITIVE_INFINITY,
  tailLength: 0,
  tailNamedRuns: 0,
};

/** The line end of Windows is one, and has no name. */
const partsOf = (text: string) => approvalTextParts(text.replaceAll("\r\n", "\n"), NO_LIMIT).parts;

/** The same as plain text, for a header. */
export const wholeText = (text: string): string =>
  partsOf(text)
    .map((part) => part.text)
    .join("");

/** An agent's text word for word: a character that no screen draws shows by its name. */
export const WholeText = ({
  selectable = true,
  ...props
}: {
  readonly text: string;
  readonly className: string;
  /** Off in a row that is tapped as a whole. */
  readonly selectable?: boolean;
}) => (
  <ApprovalTextParts
    selectable={selectable}
    parts={partsOf(props.text)}
    className={props.className}
  />
);
