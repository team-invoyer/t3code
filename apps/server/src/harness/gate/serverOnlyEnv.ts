import { SERVER_ONLY_ENV } from "../accounts/sharedHome.ts";

// CLAUDE_CONFIG_DIR is no secret: an instance's own Claude home stays for the server's own runs.
// The server's own runs need no Invoyer access, so they lose the token that sessions keep.
const SECRETS = [
  ...SERVER_ONLY_ENV.filter((key) => key !== "CLAUDE_CONFIG_DIR"),
  "INVOYER_API_TOKEN",
];

/** The env without the server's own secrets, for every claude the server spawns for itself. */
export const withoutServerOnlyEnv = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => {
  const scrubbed = { ...env };
  for (const key of SECRETS) delete scrubbed[key];
  return scrubbed;
};
