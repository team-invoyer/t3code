import type { McpServerConfig } from "@anthropic-ai/claude-agent-sdk";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";

import type { Identity } from "./router.ts";

// The Claude folder of an extra login. Everything that carries the owner's rules or a chat's
// record is a link into the shared ~/.claude; only the sign-in, its state and caches are its own.
// Its last part is `.claude`, because the owner's hooks protect transcripts by that name.

/** Folders of ~/.claude every login shares. */
export const SHARED_FOLDERS: ReadonlyArray<string> = [
  "hooks",
  "skills",
  "agents",
  "commands",
  "plugins",
  "rules",
  "output-styles",
  "workflows",
  "projects",
  "file-history",
  "tasks",
  "plans",
  "agent-memory",
  "memory",
  "scheduled-tasks",
];
const SETTINGS = "settings.json";
const RULES = "CLAUDE.md";
/** The CLI no longer reads ~/.claude/CLAUDE.md for another folder; this line brings it back. */
const RULES_IMPORT = "@~/.claude/CLAUDE.md\n";
/** The folder beside the logins that the feasibility check used. */
const TAKEN_SLUG = "check";
const SLUG = /^[a-z0-9][a-z0-9-]{0,31}$/;

export class LinkedHomeBroken extends Schema.TaggedError<LinkedHomeBroken>()("LinkedHomeBroken", {
  entry: Schema.String,
}) {
  override get message(): string {
    return `The login's Claude folder does not share the owner's ${this.entry}.`;
  }
}

/** The folder name of a login: lower case, spaces to dashes. Null when the name gives none. */
export const loginSlug = (label: string): string | null => {
  const slug = label.trim().toLowerCase().replace(/\s+/g, "-");
  return SLUG.test(slug) && slug !== TAKEN_SLUG ? slug : null;
};

const LOGIN_ID = "login-";
/** A login's account id carries its folder's name, so neither can come to belong to another. */
export const loginId = (slug: string): string => `${LOGIN_ID}${slug}`;
export const slugOfLogin = (accountId: string): string => accountId.slice(LOGIN_ID.length);

export const linkedHomeDir = (home: string, slug: string): string =>
  `${home}/.claude-logins/${slug}/.claude`;

const isTag = (tag: "NotFound" | "AlreadyExists") => (error: PlatformError.PlatformError) =>
  error.reason._tag === tag;

/**
 * Makes the login's folder, adds links that are missing and refuses anything else in their place.
 * A refused folder is left as it was found. Safe to run for several starts at once. Untraced:
 * a failure names the folder's path, and the caller says it without.
 */
export const ensureLinkedHome = Effect.fnUntraced(function* (input: {
  readonly home: string;
  readonly slug: string;
}): Effect.fn.Return<
  string,
  LinkedHomeBroken | PlatformError.PlatformError,
  FileSystem.FileSystem | Path.Path
> {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const main = path.join(input.home, ".claude");
  const dir = linkedHomeDir(input.home, input.slug);
  const folders = [path.dirname(path.dirname(dir)), path.dirname(dir), dir];
  const rules = path.join(dir, RULES);

  /** Where the link at `file` points, null when nothing is there; a real file or folder fails. */
  const linkAt = (file: string) =>
    fileSystem
      .readLink(file)
      .pipe(
        Effect.catch((error) =>
          isTag("NotFound")(error)
            ? Effect.succeed(null)
            : Effect.fail(new LinkedHomeBroken({ entry: path.basename(file) })),
        ),
      );
  const isLink = (file: string) =>
    fileSystem.readLink(file).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );
  /** True when the link is there, false when it is missing. */
  const linked = Effect.fnUntraced(function* (entry: string) {
    const target = yield* linkAt(path.join(dir, entry));
    if (target === null) return false;
    if (target !== path.join(main, entry)) return yield* new LinkedHomeBroken({ entry });
    return true;
  });
  const rulesKept = Effect.gen(function* () {
    const broken = new LinkedHomeBroken({ entry: RULES });
    if (yield* isLink(rules)) return yield* broken;
    if (!(yield* fileSystem.exists(rules))) return false;
    return (yield* fileSystem.readFileString(rules)) === RULES_IMPORT ? true : yield* broken;
  });

  // Looked at in full first, so that a refusal changes nothing.
  if (!(yield* fileSystem.exists(path.join(main, SETTINGS)))) {
    return yield* new LinkedHomeBroken({ entry: SETTINGS });
  }
  for (const folder of folders) {
    if (yield* isLink(folder)) return yield* new LinkedHomeBroken({ entry: path.basename(folder) });
  }
  const missing: Array<string> = [];
  for (const entry of [SETTINGS, ...SHARED_FOLDERS]) {
    if (!(yield* linked(entry))) missing.push(entry);
  }
  const hasRules = yield* rulesKept;

  const makeFolder = (folder: string, mode?: number) =>
    fileSystem
      .makeDirectory(folder, mode === undefined ? undefined : { mode })
      .pipe(Effect.catchIf(isTag("AlreadyExists"), () => Effect.void));
  for (const folder of folders) {
    yield* makeFolder(folder, 0o700);
    if (((yield* fileSystem.stat(folder)).mode & 0o077) !== 0)
      yield* fileSystem.chmod(folder, 0o700);
  }
  // Without them the CLI would make real folders in the login, whose content Main never sees.
  for (const entry of SHARED_FOLDERS) yield* makeFolder(path.join(main, entry));
  for (const entry of missing) {
    yield* fileSystem
      .symlink(path.join(main, entry), path.join(dir, entry))
      .pipe(Effect.catchIf(isTag("AlreadyExists"), () => linked(entry).pipe(Effect.asVoid)));
  }
  if (!hasRules) {
    // Renamed into place: another start must never read it half written.
    yield* Effect.gen(function* () {
      const staging = path.join(
        yield* fileSystem.makeTempDirectoryScoped({ directory: dir, prefix: ".rules-" }),
        RULES,
      );
      yield* fileSystem.writeFileString(staging, RULES_IMPORT);
      yield* fileSystem.rename(staging, rules);
    }).pipe(Effect.scoped);
  }
  return dir;
});

const ClaudeJson = Schema.Struct({
  oauthAccount: Schema.optional(
    Schema.Struct({
      emailAddress: Schema.optional(Schema.String),
      organizationUuid: Schema.optional(Schema.String),
    }),
  ),
  mcpServers: Schema.optional(Schema.Unknown),
});
const decodeClaudeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(ClaudeJson));
const readClaudeJson = Effect.fnUntraced(function* (file: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  return yield* fileSystem
    .readFileString(file)
    .pipe(Effect.flatMap(decodeClaudeJson), Effect.option);
});

const identityIn = (claudeJson: Option.Option<typeof ClaudeJson.Type>): Identity | null => {
  const account = Option.getOrUndefined(claudeJson)?.oauthAccount;
  return account === undefined
    ? null
    : {
        email: account.emailAddress?.trim() || null,
        organizationId: account.organizationUuid?.trim() || null,
      };
};

/** Who a Claude folder is signed in as, from its `.claude.json`, which holds no token. */
export const readLoginIdentity = Effect.fn("HarnessAccounts.readLoginIdentity")(
  (claudeJson: string) => Effect.map(readClaudeJson(claudeJson), identityIn),
);

/**
 * The same, for a decision that rests on it. The CLI rewrites this file while it runs, so one that
 * is missing or cut short is read once more before the login counts as signed out.
 */
export const readSettledIdentity = Effect.fn("HarnessAccounts.readSettledIdentity")(function* (
  claudeJson: string,
) {
  const first = yield* readClaudeJson(claudeJson);
  if (Option.isSome(first)) return identityIn(first);
  yield* Effect.sleep("250 millis");
  return yield* readLoginIdentity(claudeJson);
});

const entriesOf = (value: unknown) =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? Object.entries(value) : [];

const isMcpServer = (value: unknown): value is McpServerConfig => {
  if (value === null || typeof value !== "object") return false;
  const { command, url } = value as Record<string, unknown>;
  return typeof command === "string" || typeof url === "string";
};

/** The owner's own MCP servers. They live outside ~/.claude, so a login's folder has none. */
export const ownerMcpServers = Effect.fn("HarnessAccounts.ownerMcpServers")(function* (
  home: string,
): Effect.fn.Return<Record<string, McpServerConfig>, never, FileSystem.FileSystem> {
  const servers = Option.getOrUndefined(yield* readClaudeJson(`${home}/.claude.json`))?.mcpServers;
  const usable: Record<string, McpServerConfig> = {};
  const skipped: Array<string> = [];
  for (const [name, server] of entriesOf(servers)) {
    if (isMcpServer(server)) usable[name] = server;
    else skipped.push(name);
  }
  // Names only: an entry may hold a secret.
  if (skipped.length > 0) yield* Effect.logWarning("MCP servers a login cannot use", { skipped });
  return usable;
});
