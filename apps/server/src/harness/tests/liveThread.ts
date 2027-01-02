import { LIVE_STEP_THREAD } from "@t3tools/contracts/harnessSessions";

// What the chat that does a live step may do goes by its own id: a fork of it is the owner's and
// has none of its rights. Which chat is the ticket's own is `isLiveStepChat`'s to say.

const WITH_CHROME = `${LIVE_STEP_THREAD}chrome:`;

/** `chrome`: a page behind the owner's sign-in is checked, which only their Chrome can open. */
export const liveThreadId = (id: string, chrome: boolean) =>
  `${chrome ? WITH_CHROME : LIVE_STEP_THREAD}${id}`;

export const isLiveThread = ({ id }: { readonly id: string }) => id.startsWith(LIVE_STEP_THREAD);
export const liveThreadHasChrome = ({ id }: { readonly id: string }) => id.startsWith(WITH_CHROME);
