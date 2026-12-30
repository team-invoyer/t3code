import * as Context from "effect/Context";

// T3's own ways to a host pass none of the owner's hooks, which ask for a recorded test before a
// push. With the session rule on the server refuses them, and says who does it instead.
export const PUSHED_BY_ITS_CHAT = "The ticket's chat pushes after its test.";
export const CHANGED_BY_ITS_CHAT = "The ticket's chat changes its pull request.";

/**
 * Set around the one merge Resolver does itself, after everything a ticket's merge has to pass. With
 * the session rule on, T3's pull request service refuses every other one: a merge can deploy.
 */
export const MergesTicket = Context.Reference<boolean>("t3/harness/tickets/MergesTicket", {
  defaultValue: () => false,
});
