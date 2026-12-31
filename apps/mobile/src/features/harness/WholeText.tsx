import { approvalTextParts } from "@t3tools/client-runtime/state/thread-requests";

import { ApprovalTextParts } from "../threads/PendingApprovalCard";

const NO_LIMIT = {
  length: Number.POSITIVE_INFINITY,
  namedRuns: Number.POSITIVE_INFINITY,
  tailLength: 0,
  tailNamedRuns: 0,
};

/** An agent's text word for word: a character that no screen draws shows by its name. */
export const WholeText = (props: { readonly text: string; readonly className: string }) => (
  <ApprovalTextParts
    selectable
    parts={approvalTextParts(props.text, NO_LIMIT).parts}
    className={props.className}
  />
);
