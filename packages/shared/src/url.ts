// `URL.parse` and `URL.canParse` are missing before Safari 17/18, and client code ships unpolyfilled.
export function parseUrl(value: string, base?: string): URL | null {
  try {
    return new URL(value, base);
  } catch {
    return null;
  }
}

export function isWebUrl(value: string): boolean {
  const protocol = parseUrl(value)?.protocol;
  return protocol === "http:" || protocol === "https:";
}

/** Whose pages the apps open by name although a server says the address. */
const HOSTS_OF = {
  openai: ["openai.com", "chatgpt.com"],
  claude: ["claude.ai", "claude.com", "anthropic.com"],
  openrouter: ["openrouter.ai"],
  github: ["github.com"],
} as const;

/** Whether the address leads there. Read from the text itself: not every client's `URL` takes one apart alike. */
export function isPageOf(service: keyof typeof HOSTS_OF, address: string): boolean {
  const host = /^https:\/\/([a-zA-Z\d.-]+)(?:[/?#]|$)/u.exec(address)?.[1]?.toLowerCase();
  return (
    host !== undefined && HOSTS_OF[service].some((own) => host === own || host.endsWith(`.${own}`))
  );
}

/** The same for the sign-in of an agent. One that is neither OpenAI's nor Claude's has no pages of its own here. */
export const isSignInPageOf = (driver: string, address: string): boolean =>
  driver === "codex"
    ? isPageOf("openai", address)
    : driver === "claudeAgent"
      ? isPageOf("claude", address)
      : true;

export const INVOYER_URL = "https://invoyer.cloud/";
/** A ticket's page as its computer sent it: only an address at Invoyer itself may be called that. */
export const invoyerLink = (address: string | undefined): string | undefined =>
  address !== undefined && /^https:\/\/invoyer\.cloud(?:[/?#]|$)/iu.test(address)
    ? address
    : undefined;
