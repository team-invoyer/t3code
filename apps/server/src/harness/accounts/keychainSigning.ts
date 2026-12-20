// Who signs the Harness Keychain helper. The build script and the server read this one file, so
// the requirement the helper checks its caller against and the one the server checks the helper
// against come from the same team. The placeholder team keeps the Keychain lock off.

export const KEYCHAIN_SIGNING = {
  /** The owner's Apple Developer team id, set in Part 3 before signing. */
  teamId: "XXXXXXXXXX",
  /** The helper's code-signing identifier. */
  helperIdentifier: "codes.harness.keychain-helper",
} as const;

export interface KeychainSigning {
  readonly teamId: string;
  readonly helperIdentifier: string;
}

/** A real team id: ten capitals or digits, and not the placeholder. */
export const isTeamConfigured = (signing: KeychainSigning) =>
  /^[A-Z0-9]{10}$/u.test(signing.teamId) && signing.teamId !== "XXXXXXXXXX";

/** What the server requires of the helper before it locks Keychain items to it. */
export const helperRequirement = (signing: KeychainSigning) =>
  `anchor apple generic and identifier "${signing.helperIdentifier}" and certificate leaf[subject.OU] = "${signing.teamId}"`;

/** What the helper requires of its caller: anything the owner's team signed (the Harness app). */
export const callerRequirement = (signing: KeychainSigning) =>
  `anchor apple generic and certificate leaf[subject.OU] = "${signing.teamId}"`;

/** The installed server's listening socket, relative to the owner's home. */
export const SERVER_SOCKET = ".harness/run/credentials.sock";
