import * as Effect from "effect/Effect";

import * as InvoyerApi from "./InvoyerApi.ts";
import * as InvoyerIssueTracker from "./InvoyerIssueTracker.ts";

/**
 * The Invoyer tracker, read-only, over its own REST client. Needs the platform HttpClient, and
 * the server's `IssueTrackerHost` for the API token saved in Settings.
 */
export const make = InvoyerIssueTracker.make.pipe(
  Effect.provideServiceEffect(InvoyerApi.InvoyerApi, InvoyerApi.make),
);
