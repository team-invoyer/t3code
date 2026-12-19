// What only the server and the owner's Chrome may touch: the Keychain items Harness keeps
// (accounts' tokens, the gate's ledgers) and the native host's secret and socket, which hand
// out plaintext fills. An agent's tools are refused them outright, never asked about.

export const OWNER_SECRET =
  "That is one of the owner's secrets (a Harness Keychain item or the 1Password native host), which agents may not touch.";

// A folder that holds them counts too: a recursive search reads what is inside.
const SECRET_NAMES = [
  "host.secret",
  "credentials.sock",
  "native-host",
  "application support/harness",
];
// Harness Keychain services: `harness-account-*`, `gate-trusted-hosts`, `gate-project-settings`.
const KEYCHAIN_SERVICE = /(harness|gate)-/i;
const KEYCHAIN_DUMPS = ["dump-keychain", "export"];
const FILE_FIELDS = ["file_path", "notebook_path", "path"];

const namesSecret = (text: string) => {
  const lower = text.toLowerCase();
  return SECRET_NAMES.some((name) => lower.includes(name));
};

/** Why a shell command is refused, or undefined. Quotes and escapes do not hide a name. */
export function secretCommandRefusal(command: string): string | undefined {
  const plain = command.replace(/["'\\]/g, "");
  if (namesSecret(plain)) return OWNER_SECRET;
  for (const part of plain.split(/[;&|()\n`]|\$\(/)) {
    const words = part.split(/\s+/u).filter((word) => word.length > 0);
    const at = words.findIndex((word) => word.slice(word.lastIndexOf("/") + 1) === "security");
    if (at === -1) continue;
    const rest = words.slice(at + 1);
    if (KEYCHAIN_DUMPS.includes(rest[0] ?? "") || rest.some((word) => KEYCHAIN_SERVICE.test(word)))
      return OWNER_SECRET;
  }
  return undefined;
}

/** The path a file tool's call names among the owner's secrets, or undefined. */
export function secretFilePath(toolInput: unknown): string | undefined {
  if (toolInput === null || typeof toolInput !== "object") return undefined;
  const fields = toolInput as Record<string, unknown>;
  for (const field of FILE_FIELDS) {
    const value = fields[field];
    if (typeof value === "string" && namesSecret(value)) return value;
  }
  return undefined;
}
