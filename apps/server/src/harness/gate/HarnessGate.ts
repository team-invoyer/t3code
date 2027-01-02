// Port of Harness `services/gate/` and the settings hold of `project_settings.rs`: a command runs
// unless it does something that can't be undone or that reaches other people, and then it waits for
// the owner's click; a folder whose Claude settings can change what runs waits for the owner's look.
// Nothing answers either but the owner.
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import type * as Stream from "effect/Stream";

import type { HarnessRule, HarnessRulesReport } from "@t3tools/contracts/harnessGate";
import * as HostProcess from "@t3tools/shared/HostProcess";

import { ServerConfig } from "../../config.ts";

import * as Keychain from "../accounts/keychain.ts";
import { ownerHookRefusal, rulesReport, signsOffPushes } from "../rules/rulesReport.ts";
import { whyNotAsked } from "../tests/questionFault.ts";
import type { TicketFolder } from "../units/HarnessEngine.ts";
import { openGateLog, type GateLogEntry, type GateLogRow } from "./gateLog.ts";
import {
  copiesIn,
  headAt,
  hookReads,
  isAgents,
  ledTo,
  mainFolderOf,
  pushesItsTicket,
  pushesOrigin,
  realFolder,
  repositoryAt,
  repositoryName,
  repositoryOf,
  UNDERMINES,
  type Repository,
} from "./gitPush.ts";
import { type AllowedCommands, type CommandsLeft, makeAllowedCommands } from "./allowedCommands.ts";
import {
  changesOutside,
  fileOutside,
  isRefused,
  sendsOwn,
  type OutsideChange,
  stopsByName,
  TOO_MUCH,
  writesMarks,
} from "./outside.ts";
import {
  LIVE_STEP_CHANGED,
  LIVE_STEP_ENDS,
  LIVE_STEP_UNREAD,
  LIVE_STEP_UNWANTED,
  LIVE_STEP_OVER,
  LIVE_STEP_WRITES,
  type LiveCommands,
  makeLiveCommands,
} from "./liveCommands.ts";
import { landing } from "./keeps.ts";
import { destructive, gateHits, makesWorktree, readsGitOnly, type GateHit } from "./matcher.ts";
import { type Searched, secretToRead, secretToSearch } from "./handsOut.ts";
import {
  OWNER_SECRET,
  secretCommandRefusal,
  secretFilePath,
  unsandboxedSecretRefusal,
} from "./ownerSecrets.ts";
import {
  isUnread,
  scan,
  settingsDigest,
  userSettings,
  type SettingsSource,
} from "./projectSettings.ts";
import { runFolder } from "../runFolder.ts";
import { read, type WorkRoots } from "./shellText.ts";
import * as SshConfig from "./sshConfig.ts";

/** Said to an agent that tries to work in a git worktree, whichever tool it uses for it. */
export const NO_WORKSPACE =
  "This app works on a git branch in the project folder. Do not make a worktree or a second working folder yourself: a sub-session in its own worktree comes only from mcp__ccd_session__start_session. Commit or stash here and switch branch; if the changes here are not yours, ask the owner.";
/** T3's tool that moves a thread into a new worktree, outside the units board. */
const WORKTREE_HANDOFF_TOOL = "mcp__t3-code__t3_worktree_handoff";
/** T3's merge tool; merging may deploy production, so only the owner's Merge click merges. */
const PULL_REQUEST_MERGE_TOOL = "mcp__t3-code__pull_request_merge";
export const OWNER_MERGE_ONLY =
  "Only the owner merges, with the Merge button in the session. Tell the owner the pull request is ready to merge.";
const WRITE_TOOLS = ["Write", "Edit", "MultiEdit", "NotebookEdit"];
const ASK_TOOL = "AskUserQuestion";
/** The tools that read or write a file by path; none may touch the owner's secrets. */
const FILE_TOOLS = ["Read", ...WRITE_TOOLS, "Grep", "Glob"];
export const HOOK_MATCHER = [
  "Bash",
  "Monitor",
  "Agent",
  "Task",
  "EnterWorktree",
  ASK_TOOL,
  WORKTREE_HANDOFF_TOOL,
  PULL_REQUEST_MERGE_TOOL,
  ...FILE_TOOLS,
].join("|");
/** The hook's limit in the CLI; when a hook runs out of time the CLI may let the command through. */
export const HOOK_SECONDS = 3600;
const PATIENCE_MS = 3590_000;
const NO_COMMAND = "The server gate found no command in the tool call, so it was not run.";
const UNREAD_SECRETS =
  "The app could not check this call for the owner's secrets, so it was not run. Write it in a simpler way.";
/** Shown for a command that breaks a check: what it does is the owner's to judge. */
const UNREAD: OutsideChange = {
  path: undefined,
  deletes: false,
  says: "The app can't read this command.",
};
const NO_ANSWER = "Nobody answered, so the command was not run.";
/** What the owner allowed for the live system when the command itself names no server. */
const LIVE_SYSTEM = "live system";

export type GateVerdict =
  | { readonly behavior: "allow" }
  | { readonly behavior: "deny"; readonly reason: string };

/** What the owner is asked about one command. */
export interface GateQuestion {
  readonly threadId: string;
  readonly command: string;
  readonly hits: ReadonlyArray<GateHit>;
  readonly hosts: ReadonlyArray<string>;
  /** The hits the owner has not trusted, git's with where it leads; none when a trusted host is asked about. */
  readonly strangers: ReadonlyArray<GateHit>;
  /** Why the command is asked even on a trusted host. */
  readonly destructive: string | undefined;
  /** What it changes outside the project, its worktrees and temp folders. */
  readonly outside: OutsideChange | undefined;
  /** Whether "allow for this session" may be offered: no push, every host named, its SSH configuration plain. */
  readonly sessionAllowed: boolean;
  /** Whether trusting its servers may be offered: the same kind of command is then not asked again. */
  readonly alwaysAllowed: boolean;
}

export type OwnerAnswer =
  | { readonly type: "once" }
  | { readonly type: "session" }
  /** Allow this command and trust its hosts from now on for commands that only read. */
  | { readonly type: "always" }
  | { readonly type: "deny"; readonly message?: string | undefined }
  /** The question went away, or never reached the owner: that is not their no. */
  | { readonly type: "none"; readonly why?: string };

const decodeLedger = Schema.decodeUnknownEffect(Schema.Record(Schema.String, Schema.String));

export interface SettingsCard {
  readonly folder: string;
  readonly sources: ReadonlyArray<SettingsSource>;
  /** What the owner's click sends back, so it names what the card showed. */
  readonly seen: string;
  readonly threadIds: ReadonlyArray<string>;
}

export class HarnessSettingsPending extends Schema.TaggedError<HarnessSettingsPending>()(
  "HarnessSettingsPending",
  { folder: Schema.String, paths: Schema.Array(Schema.String) },
) {
  override get message(): string {
    return `The owner has not approved the Claude settings in ${this.folder} (${this.paths.join(", ")}). The session waits in Waiting on you.`;
  }
}

export class HarnessGateError extends Schema.TaggedError<HarnessGateError>()("HarnessGateError", {
  detail: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return this.detail;
  }
}

/** Where the owner's lasting marks live: outside every file an agent's folder holds. */
export class GateLedger extends Context.Service<
  GateLedger,
  {
    readonly read: (name: string) => Effect.Effect<Record<string, string>>;
    readonly write: (
      name: string,
      ledger: Record<string, string>,
    ) => Effect.Effect<void, HarnessGateError>;
  }
>()("t3/harness/gate/HarnessGate/GateLedger") {}

const ledgerId = (name: string) => `gate-${name}`;

const markError = (cause: unknown) =>
  new HarnessGateError({ detail: "The app could not keep the owner's mark.", cause });

/**
 * One signed Keychain item per ledger. One that cannot be read counts as empty, and a mark whose
 * signature fails is dropped, so it trusts nothing it did not write.
 */
export const keychainLedgerLayer = Layer.effect(
  GateLedger,
  Effect.gen(function* () {
    const ledgers = yield* Keychain.makeSignedLedgers;
    return {
      read: Effect.fn("GateLedger.read")(
        function* (name: string) {
          return yield* decodeLedger(yield* ledgers.read(ledgerId(name)));
        },
        Effect.orElseSucceed((): Record<string, string> => ({})),
      ),
      write: Effect.fn("GateLedger.write")(function* (
        name: string,
        ledger: Record<string, string>,
      ) {
        if (Object.keys(ledger).length === 0) return yield* ledgers.remove(ledgerId(name));
        yield* ledgers.write(ledgerId(name), ledger);
      }, Effect.mapError(markError)),
    };
  }),
);

export const memoryLedgerLayer = Layer.sync(GateLedger, () => {
  const ledgers = new Map<string, Record<string, string>>();
  return {
    read: Effect.fn("GateLedger.read")((name: string) =>
      Effect.sync(() => ({ ...ledgers.get(name) })),
    ),
    write: Effect.fn("GateLedger.write")((name: string, ledger: Record<string, string>) =>
      Effect.sync(() => void ledgers.set(name, { ...ledger })),
    ),
  };
});

const TRUSTED = "trusted-hosts";
const SETTINGS = "project-settings";
/** The gate's Keychain items, for the owner's relock. */
export const GATE_LEDGER_ITEMS = [ledgerId(TRUSTED), ledgerId(SETTINGS)];

export class HarnessGate extends Context.Service<
  HarnessGate,
  {
    /**
     * The gate's PreToolUse decision for one tool call, or undefined for no opinion. A command
     * that names a server waits for `ask`, which puts the question to the owner.
     */
    readonly preToolUse: (input: {
      readonly threadId: string;
      readonly toolName: string;
      readonly toolInput: unknown;
      /** The session's folder; work confined to it, its project's worktrees and temp is not asked. */
      readonly cwd?: string | undefined;
      /** Where its shell stands now, when that is not `cwd`. */
      readonly shellCwd?: string | undefined;
      /** The tickets its chat, its coordinator and its sub-sessions are linked to, by the owner. */
      readonly family?: Effect.Effect<ReadonlyArray<string>>;
      readonly ask: (question: GateQuestion) => Effect.Effect<OwnerAnswer>;
    }) => Effect.Effect<GateVerdict | undefined>;
    /** The owner takes back what they allowed a chat "for the session". */
    readonly revokeSession: (threadId: string) => Effect.Effect<void>;
    /**
     * Fails while `cwd` holds Claude settings the owner has not approved as they are now. The first
     * call for a session also notes where its repository's remotes lead, or those of the copies in
     * its ticket's folder. `ticketFolder` says which copies those are, for what lies in the folder
     * is the agent's; without it there are none.
     */
    readonly holdSettings: (
      threadId: string,
      cwd: string,
      ticketFolder?: Pick<TicketFolder, "projectFolder" | "gitData"> | null,
      /** The ticket it runs under: branches named after it are the chat's. */
      ticket?: string | null,
      /** When the chat was made, in milliseconds: files from before are the owner's. */
      startedAt?: number,
    ) => Effect.Effect<void, HarnessSettingsPending>;
    /**
     * Lets the chat push from `copy`, a repository's copy in its ticket's folder, to where its
     * `origin` leads now. For a copy made after the session started, once it is complete; one it
     * already knows stays as it was first seen.
     */
    readonly trustCopy: (threadId: string, copy: string) => Effect.Effect<void>;
    /** Makes the chat a live step's: from here on it runs these on a server, and never asks. */
    readonly openLive: (step: LiveCommands) => Effect.Effect<void, HarnessGateError>;
    readonly closeLive: (threadId: string) => Effect.Effect<void>;
    /**
     * The owner's OK to put it live allows these commands in the chat that asked: word for word,
     * each as often as it stands there, for 30 minutes at most. All others are asked as before.
     */
    readonly allowCommands: (input: AllowedCommands) => Effect.Effect<void>;
    /** Ends those of a ticket. Answers the chat that has not run all of them, else null. */
    readonly endCommands: (ticket: string) => Effect.Effect<string | null>;
    /** Of the ticket's OK that allowed any last. Null when this server knows of none. */
    readonly commandsLeft: (ticket: string) => Effect.Effect<CommandsLeft | null>;
    /** Commands were allowed, one of them runs, or they may not run any more. */
    readonly commandsChanges: Stream.Stream<void>;
    /** Where the owner's own hooks read what the chat may put live; null when it may nothing. */
    readonly liveFile: (threadId: string) => Effect.Effect<string | null>;
    readonly settingsCards: () => Effect.Effect<ReadonlyArray<SettingsCard>>;
    /** The owner's click on a settings card; "stale" when the folder changed since the card. */
    readonly approveSettings: (
      folder: string,
      seen: string,
    ) => Effect.Effect<"done" | "stale" | "missing", HarnessGateError>;
    /** Trust these hosts for commands that only read, while the SSH configuration stays as it is. */
    readonly trust: (pairs: ReadonlyArray<GateHit>) => Effect.Effect<void, HarnessGateError>;
    readonly distrust: (tool: string, host: string) => Effect.Effect<boolean, HarnessGateError>;
    /** Records a failed tool result that is one of the owner's own hooks refusing the call. */
    readonly noteHookRefusal: (input: {
      readonly threadId: string;
      readonly call: string;
      readonly output: string;
    }) => Effect.Effect<void>;
    readonly report: (days: number) => Effect.Effect<HarnessRulesReport>;
    readonly snapshot: () => Effect.Effect<{
      readonly log: ReadonlyArray<GateLogRow>;
      readonly trusted: ReadonlyArray<{ readonly tool: string; readonly host: string }>;
      readonly allows: ReadonlyArray<{
        readonly threadId: string;
        readonly tool: string;
        readonly host: string;
      }>;
      readonly settings: ReadonlyArray<SettingsCard>;
    }>;
  }
>()("t3/harness/gate/HarnessGate") {}

const pairKey = (tool: string, host: string) => `${tool.toLowerCase()}|${host.toLowerCase()}`;
/** What `read` finds in a tool call's text, or `unread` when the text breaks it. The text is not logged. */
const orUnread = <A, B>(check: string, read: () => A, unread: B) =>
  Effect.sync(read).pipe(
    Effect.catchDefect((defect) =>
      Effect.logWarning("The gate could not read a tool call", {
        check,
        error: defect instanceof Error ? defect.name : typeof defect,
      }).pipe(Effect.as(unread)),
    ),
  );
const hostsOf = (hits: ReadonlyArray<GateHit>) =>
  [
    ...new Set(hits.flatMap((hit) => (hit.host === null ? [] : [hit.host.toLowerCase()]))),
  ].toSorted();
const hostKnown = (hits: ReadonlyArray<GateHit>) =>
  hits.length > 0 && hits.every((hit) => hit.host !== null);
const AS_IT_IS = (hit: GateHit) => hit;
/** A push is known by its remote's name, which says neither where it leads nor what it does there. */
const onceOnly = (hits: ReadonlyArray<GateHit>) =>
  hits.some(({ tool, reads }) => tool === "git" && !reads);
/** Why a command is asked about even on a trusted host. */
const changes = (command: string, hits: ReadonlyArray<GateHit>) =>
  hits.some(({ sends }) => sends) ? "it sends data" : destructive(command);
/** A trusted host passes only these: reads, and what plainly only looks. */
const onlyReads = (hits: ReadonlyArray<GateHit>) => hits.every((hit) => hit.reads || hit.free);
/** Looks at a server, which is free only on the owner's own. A clone and the ticket itself are free anywhere. */
const looksAtServer = (hit: GateHit) => hit.free === true && !["git", "curl"].includes(hit.tool);
const pairsOf = (hits: ReadonlyArray<GateHit>) => [
  ...new Set(hits.flatMap((hit) => (hit.host === null ? [] : [pairKey(hit.tool, hit.host)]))),
];

/** They show what is in a file. */
const READ_TOOLS = ["Read", "Grep"];
const readFile = (toolInput: unknown): string | undefined => {
  if (toolInput === null || typeof toolInput !== "object") return undefined;
  const { file_path, path } = toolInput as Record<string, unknown>;
  const file = file_path ?? path;
  return typeof file === "string" ? file : undefined;
};
const writtenFile = (toolInput: unknown): string | undefined => {
  if (toolInput === null || typeof toolInput !== "object") return undefined;
  const { file_path, notebook_path } = toolInput as Record<string, unknown>;
  const file = file_path ?? notebook_path;
  return typeof file === "string" ? file : undefined;
};

const commandOf = (toolInput: unknown): unknown =>
  toolInput !== null && typeof toolInput === "object"
    ? (toolInput as Record<string, unknown>).command
    : undefined;

export const makeGate = Effect.fn("HarnessGate.make")(function* (input: {
  readonly sshUser: string;
  readonly sshSystem: string;
  readonly home: string;
  /** Append-only gate log file; none keeps it in memory. */
  readonly logFile?: string;
  /** Where sessions' worktrees live, one folder per project. */
  readonly worktreesDir: string;
  /** `$TMPDIR` as sessions see it. */
  readonly tempDir: string;
  /** The server's own folder for running things, which no agent's command writes to. */
  readonly runDir?: string;
}) {
  const ledger = yield* GateLedger;
  // one read-modify-write of a ledger at a time, so no owner's mark is lost
  const lock = yield* Semaphore.make(1);
  const updateLedger = (name: string, change: (marks: Record<string, string>) => void) =>
    ledger.read(name).pipe(
      Effect.tap((marks) => Effect.sync(() => change(marks))),
      Effect.flatMap((marks) => ledger.write(name, marks)),
      lock.withPermits(1),
    );
  const path = yield* Path.Path;
  // By chat, what the owner allowed it "for the session". That outlives Claude's own processes, which
  // the app replaces between turns, but not this one: nothing stored can stand for a click.
  const allows = new Map<string, Map<string, string>>();
  const waitingSettings = new Map<string, Set<string>>();
  /** Each session's repository as it was when the session started. */
  const started = new Map<string, Repository | undefined>();
  /** Each chat's own copies in its ticket's folder, as they were when it got them. */
  const copies = new Map<string, Map<string, Repository | undefined>>();
  /** Of each chat in a ticket's folder: the project whose plain files the app linked into it. */
  const linked = new Map<string, WorkRoots["linked"]>();
  /** Of each chat in a worktree: the main folder of its repository. */
  const mainFolders = new Map<string, string | undefined>();
  const tickets = new Map<string, string | null>();
  /** When each chat started. */
  const since = new Map<string, number>();
  /** The branches a session's repository and copies stood on when it started or got them. */
  const branches = new Map<string, Set<string>>();
  const noteBranch = (threadId: string, folder: string) => {
    const branch = headAt(folder)?.branch;
    if (branch === undefined) return;
    branches.set(threadId, (branches.get(threadId) ?? new Set<string>()).add(branch));
  };
  const log = yield* openGateLog(input.logFile);
  const live = yield* makeLiveCommands(
    input.runDir === undefined ? undefined : path.join(input.runDir, "live"),
  );
  const justAllowed = yield* makeAllowedCommands;
  const stamp = () => SshConfig.stamp(input.sshUser, input.sshSystem);

  const record = (row: GateLogEntry & { readonly rule: HarnessRule }) => log.append(row);

  /** A tool refused whatever its input says; the log holds its name only. */
  const refuseTool = Effect.fn("HarnessGate.refuseTool")(function* (
    threadId: string,
    toolName: string,
    rule: HarnessRule,
    reason: string,
  ) {
    yield* record({ threadId, command: toolName, hosts: [], status: "refused", reason, rule });
    return { behavior: "deny", reason } satisfies GateVerdict;
  });

  const trustedPairs = Effect.fn("HarnessGate.trustedPairs")(function* () {
    const current = stamp();
    const marks = yield* ledger.read(TRUSTED);
    return new Set(
      Object.entries(marks).flatMap(([pair, config]) => (config === current ? [pair] : [])),
    );
  });

  /** Whether a server is the owner's: they trusted it, or their own SSH configuration names it. */
  const ownersServers = Effect.fn("HarnessGate.ownersServers")(function* (
    hits: ReadonlyArray<GateHit>,
  ) {
    const hosts = hostsOf(hits.filter(looksAtServer));
    const own = new Set(hosts.filter((host) => SshConfig.names(input.sshUser, host)));
    // the ledger is asked only for what that leaves open
    if (own.size < hosts.length)
      for (const pair of yield* trustedPairs()) own.add(pair.slice(pair.indexOf("|") + 1));
    return own as ReadonlySet<string>;
  });

  const strangersIn = Effect.fn("HarnessGate.strangersIn")(function* (
    hits: ReadonlyArray<GateHit>,
  ) {
    const trusted = yield* trustedPairs();
    const own = yield* ownersServers(hits);
    return hits.filter(
      (hit) =>
        hit.host === null ||
        !(
          trusted.has(pairKey(hit.tool, hit.host)) ||
          (looksAtServer(hit) && own.has(hit.host.toLowerCase()))
        ),
    );
  });

  const covered = (threadId: string, pairs: ReadonlyArray<string>) => {
    const own = allows.get(threadId);
    const current = stamp();
    return own !== undefined && pairs.every((pair) => own.get(pair) === current);
  };

  const sessionAllowed = (hits: ReadonlyArray<GateHit>) =>
    hostKnown(hits) &&
    !onceOnly(hits) &&
    hostsOf(hits).every(
      (host) => SshConfig.refusal(input.sshUser, input.sshSystem, host) === undefined,
    );

  const trust = Effect.fn("HarnessGate.trust")(function* (pairs: ReadonlyArray<GateHit>) {
    if (!hostKnown(pairs)) {
      return yield* new HarnessGateError({
        detail: "A command whose server is not known can only be allowed once.",
      });
    }
    const refused = hostsOf(pairs)
      .map((host) => SshConfig.refusal(input.sshUser, input.sshSystem, host))
      .find((why) => why !== undefined);
    if (refused !== undefined) {
      return yield* new HarnessGateError({
        detail: `${refused} A command that uses it can only be allowed once.`,
      });
    }
    const current = stamp();
    yield* updateLedger(TRUSTED, (marks) => {
      for (const pair of pairsOf(pairs)) marks[pair] = current;
    });
  });

  const noteCopy = (threadId: string, copy: string) => {
    const at = realFolder(copy);
    if (at === undefined) return;
    const own = copies.get(threadId) ?? new Map<string, Repository | undefined>();
    if (!own.has(at)) {
      own.set(at, repositoryAt(at, input.home));
      noteBranch(threadId, at);
    }
    copies.set(threadId, own);
  };

  /** `<worktrees>/<project>/<ticket>`: only there is a git worktree one of the chat's own copies. */
  const isTicketFolder = (folder: string) => {
    const [project, ticket] = path
      .relative(path.resolve(input.worktreesDir), folder)
      .split(path.sep);
    return project !== ".." && ticket !== undefined;
  };

  /**
   * A session may push to `origin` without a card while it leads where it led when the session
   * started or got the copy it names, and only while the owner's own hook judges every push.
   */
  const originIsFree = (
    threadId: string,
    toolName: string,
    folder: string,
    { folder: own, remotes, copy, isSibling }: Repository,
    command: string,
  ): boolean => {
    const start =
      copy === undefined || isSibling ? started.get(threadId) : copies.get(threadId)?.get(copy);
    if (isSibling && !pushesItsTicket(command, copy, tickets.get(threadId) ?? null)) return false;
    const address = remotes.get("origin");
    return (
      address !== undefined &&
      start?.folder === own &&
      start.remotes.get("origin") === address &&
      signsOffPushes(userSettings(input.home) ?? "", toolName) &&
      !scan(folder, input.home).some(({ text }) => UNDERMINES.test(text))
    );
  };

  const workRoots = (threadId: string, cwd: string, shellCwd = cwd): WorkRoots => {
    const holds = (folder: string, inner: string) => {
      const relative = path.relative(folder, inner);
      return relative !== ".." && !relative.startsWith(`..${path.sep}`);
    };
    const folder = path.resolve(cwd);
    const worktrees = path.resolve(input.worktreesDir);
    const project =
      folder !== worktrees && holds(worktrees, folder)
        ? path.relative(worktrees, folder).split(path.sep)[0]!
        : path.basename(folder);
    return {
      since: since.get(threadId),
      isOwners: !holds(worktrees, folder),
      isLive: live.has(threadId),
      repositories: new Set(
        [started.get(threadId), ...(copies.get(threadId)?.values() ?? [])].flatMap((repository) => {
          const address = repository?.remotes.get("origin");
          return address === undefined ? [] : (repositoryName(address)?.toLowerCase() ?? []);
        }),
      ),
      cwd: path.resolve(shellCwd),
      // a folder that holds the home folder is no project
      roots: holds(folder, input.home) ? [] : [folder, path.join(worktrees, project)],
      tempDir: input.tempDir,
      home: input.home,
      linked: linked.get(threadId),
      main: mainFolders.get(threadId),
      own: {
        ticket: tickets.get(threadId) ?? null,
        branches: branches.get(threadId) ?? new Set<string>(),
      },
    };
  };

  /** What the text of a command shows. */
  /** The repository a command's git part works in; none is looked for without such a part. */
  const repositoryIn = (
    reached: ReadonlyArray<GateHit>,
    command: string,
    folder: string | undefined,
    roots: WorkRoots | undefined,
  ) =>
    folder !== undefined && roots !== undefined && reached.some(({ tool }) => tool === "git")
      ? repositoryOf(command, roots, folder)
      : undefined;

  /** The servers a command names, for the log. */
  const serversOf = (command: string, folder: string | undefined, roots: WorkRoots | undefined) =>
    orUnread(
      "servers",
      () => {
        const reached = gateHits(command);
        const repository = repositoryIn(reached, command, folder, roots);
        return hostsOf(reached.map(ledTo(command, repository, roots)));
      },
      [] as Array<string>,
    );

  const judge = (
    threadId: string,
    toolName: string,
    command: string,
    folder: string | undefined,
    roots: WorkRoots | undefined,
    own: ReadonlyArray<string>,
    reached: ReadonlyArray<GateHit>,
    servers: ReadonlySet<string>,
  ) => {
    /** Nobody is asked about these: git's own reads, and what only looks where the owner is at home. */
    const needsNobody = (hit: GateHit) =>
      readsGitOnly([hit]) ||
      (hit.free === true &&
        // Decided, not missed: a whole `$DATABASE_URL` stays free to read. No card could remember a
        // server without a name, and a chat can connect anywhere with a script it runs from a file.
        (!looksAtServer(hit) || hit.host === null || servers.has(hit.host.toLowerCase())));
    const repository = repositoryIn(reached, command, folder, roots);
    const free =
      folder !== undefined &&
      repository !== undefined &&
      hookReads(command) &&
      originIsFree(threadId, toolName, folder, repository, command);
    const isLive = live.has(threadId);
    const all = free
      ? gateHits(command, pushesOrigin, own, () => roots !== undefined && sendsOwn(command, roots))
      : reached;
    const hits = isLive ? (readsGitOnly(all) ? [] : all) : all.filter((hit) => !needsNobody(hit));
    const outside = roots === undefined ? undefined : changesOutside(command, roots);
    return {
      worktree: makesWorktree(command),
      reached,
      hits,
      named: ledTo(command, repository, roots),
      outside,
      // what a fetch writes here is judged as outside
      reads: onlyReads(hits),
    };
  };

  const request = Effect.fn("HarnessGate.request")(function* (
    threadId: string,
    toolName: string,
    command: string,
    folder: string | undefined,
    roots: WorkRoots | undefined,
    family: Effect.Effect<ReadonlyArray<string>>,
    ask: (question: GateQuestion) => Effect.Effect<OwnerAnswer>,
  ) {
    const secret = yield* orUnread(
      "secrets",
      () => secretCommandRefusal(command, input.home),
      UNREAD_SECRETS,
    );
    if (secret !== undefined) return yield* refuseTool(threadId, toolName, "secrets", secret);
    // Before all that lets a command run: neither the owner's OK nor a card is for these.
    const marks = yield* orUnread(
      "marks",
      () => writesMarks(command, roots ?? workRoots(threadId, input.home)),
      TOO_MUCH,
    );
    if (marks !== undefined) return yield* refuseTool(threadId, toolName, "signOff", marks);
    const runsLive = Effect.fnUntraced(function* (reason: string) {
      const named = yield* serversOf(command, folder, roots);
      const hosts = named.length > 0 ? named : [LIVE_SYSTEM];
      yield* record({ threadId, command, hosts, status: "allowed_once", reason, rule: "servers" });
      return { behavior: "allow" } satisfies GateVerdict;
    });
    if (!(yield* live.intact(threadId))) {
      return yield* stopLive(threadId, command, LIVE_STEP_CHANGED);
    }
    if (live.owns(threadId, command)) {
      const isWanted = yield* live.isWanted(threadId);
      if (isWanted === null) {
        return yield* refuseTool(threadId, toolName, "servers", LIVE_STEP_UNREAD);
      }
      if (!isWanted) return yield* stopLive(threadId, command, LIVE_STEP_UNWANTED);
    }
    if (live.take(threadId, command)) return yield* runsLive("allowed in the ticket's chat");
    if (live.owns(threadId, command)) return yield* stopLive(threadId, command);
    if (yield* justAllowed.take(threadId, command)) {
      return yield* runsLive("allowed with the owner's OK to put it live");
    }
    const stops = yield* orUnread(
      "stops",
      () => stopsByName(command, roots ?? workRoots(threadId, input.home)),
      undefined,
    );
    if (stops !== undefined) {
      yield* record({
        threadId,
        command,
        hosts: yield* serversOf(command, folder, roots),
        status: "refused",
        reason: stops,
        rule: "outside",
      });
      return { behavior: "deny", reason: stops } satisfies GateVerdict;
    }
    const refused = yield* orUnread(
      "refused",
      () => isRefused(command, roots ?? workRoots(threadId, input.home)),
      undefined,
    );
    if (refused !== undefined) {
      if (live.has(threadId)) return yield* stopLive(threadId, command);
      return yield* refuseTool(threadId, toolName, "outside", refused);
    }
    const ticket = tickets.get(threadId) ?? null;
    const own = [
      ...(ticket === null ? [] : [ticket]),
      // looked up only where it matters
      ...(/\binvoyer\.cloud\b/.test(command) ? yield* family : []),
    ];
    const ownBody = () => roots !== undefined && sendsOwn(command, roots);
    const found = yield* orUnread(
      "hits",
      () => gateHits(command, undefined, own, ownBody),
      undefined,
    );
    if (found === undefined) return yield* askOwner(threadId, command, [], AS_IT_IS, UNREAD, ask);
    const servers = yield* ownersServers(found);
    const judged = yield* orUnread(
      "command",
      () => judge(threadId, toolName, command, folder, roots, own, found, servers),
      undefined,
    );
    if (judged === undefined) return yield* askOwner(threadId, command, [], AS_IT_IS, UNREAD, ask);
    const { reached, hits, named, outside, reads } = judged;
    if (judged.worktree) {
      yield* record({
        threadId,
        command,
        hosts: [],
        status: "refused",
        reason: NO_WORKSPACE,
        rule: "worktree",
      });
      return { behavior: "deny", reason: NO_WORKSPACE } satisfies GateVerdict;
    }
    if (outside !== undefined) return yield* askOwner(threadId, command, hits, named, outside, ask);
    if (reached.length === 0) return undefined;
    const pairs = pairsOf(hits);
    const allowed =
      hits.length === 0 ||
      (hostKnown(hits) &&
        !onceOnly(hits) &&
        (covered(threadId, pairs) || (reads && (yield* strangersIn(hits)).length === 0)));
    if (allowed) {
      yield* record({
        threadId,
        command,
        hosts: hostsOf(reached.map(named)),
        status: "auto_allowed",
        reason: null,
        rule: "servers",
      });
      // no question of the gate's; what the chat's own mode asks about stays with Claude
      if (!live.has(threadId) && reached.some((hit) => hit.free)) return undefined;
      return { behavior: "allow" } satisfies GateVerdict;
    }
    return yield* askOwner(threadId, command, hits, named, undefined, ask);
  });

  /** A live step asks nobody here: what it may not run goes back to the ticket's chat. */
  const stopLive = Effect.fn("HarnessGate.stopLive")(function* (
    threadId: string,
    command: string,
    note: string | null = null,
  ) {
    const reason = note === null ? LIVE_STEP_OVER : `${note} ${LIVE_STEP_ENDS}`;
    yield* record({
      threadId,
      command,
      hosts: yield* serversOf(command, undefined, undefined),
      status: "refused",
      reason,
      rule: "servers",
    });
    yield* live.stop(threadId, command, note);
    return { behavior: "deny", reason } satisfies GateVerdict;
  });

  const askOwner = Effect.fn("HarnessGate.askOwner")(function* (
    threadId: string,
    command: string,
    hits: ReadonlyArray<GateHit>,
    /** The hit as the owner reads it. */
    named: (hit: GateHit) => GateHit,
    outside: OutsideChange | undefined,
    ask: (question: GateQuestion) => Effect.Effect<OwnerAnswer>,
  ) {
    if (live.has(threadId)) return yield* stopLive(threadId, command);
    const hosts = hostsOf(hits.map(named));
    const strange = new Set(yield* strangersIn(hits));
    const rule = outside === undefined ? "servers" : "outside";
    const asked = outside?.says ?? null;
    // an allowance names servers, so it cannot cover a change on this Mac
    const lasts = outside === undefined && sessionAllowed(hits);
    const question: GateQuestion = {
      threadId,
      command,
      hits,
      hosts,
      // the owner trusts a server, not a text that only seems to name it
      strangers: hits.flatMap((hit) => {
        const shown = named(hit);
        return strange.has(hit) || shown.host === null ? [shown] : [];
      }),
      // its words are searched as a whole, so beside other commands it may speak of those
      destructive: yield* orUnread(
        "destructive",
        () => (read(command)[0]?.commands.length === 1 ? changes(command, hits) : undefined),
        undefined,
      ),
      outside,
      sessionAllowed: lasts,
      alwaysAllowed: lasts && onlyReads(hits),
    };
    const answered = yield* ask(question).pipe(
      Effect.timeoutOption(PATIENCE_MS),
      Effect.onInterrupt(() =>
        record({
          threadId,
          command,
          hosts,
          status: "closed",
          reason: "The hook stopped waiting.",
          rule,
        }),
      ),
    );
    // No answer in time is not the owner's no; the log says so.
    const answer = Option.getOrElse(answered, (): OwnerAnswer => ({ type: "none" }));
    if (answer.type === "none") {
      const { why } = answer;
      const reason = Option.isNone(answered) ? "timeout" : (why ?? "The chat stopped waiting.");
      yield* record({ threadId, command, hosts, status: "closed", reason, rule });
      return { behavior: "deny", reason: why ?? NO_ANSWER } satisfies GateVerdict;
    }
    if (answer.type === "deny") {
      const message = answer.message?.trim() ?? "";
      yield* record({
        threadId,
        command,
        hosts,
        status: "denied",
        reason: message === "" ? asked : message,
        rule,
      });
      return {
        behavior: "deny",
        reason:
          message === ""
            ? "The owner denied this command."
            : `The owner denied this command: ${message}`,
      } satisfies GateVerdict;
    }
    // a lasting answer is honoured only where it was offered; otherwise it counts once
    if (answer.type === "always" && question.alwaysAllowed) {
      yield* trust(hits).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("The gate could not keep a trusted host", { cause }),
        ),
      );
    }
    if (answer.type === "session" && question.sessionAllowed) {
      const own = allows.get(threadId) ?? new Map<string, string>();
      const current = stamp();
      for (const pair of pairsOf(hits)) own.set(pair, current);
      allows.set(threadId, own);
      yield* record({
        threadId,
        command,
        hosts,
        status: "allowed_for_session",
        reason: asked,
        rule,
      });
    } else {
      yield* record({ threadId, command, hosts, status: "allowed_once", reason: asked, rule });
    }
    return { behavior: "allow" } satisfies GateVerdict;
  });

  const preToolUse = Effect.fn("HarnessGate.preToolUse")(function* ({
    threadId,
    toolName,
    toolInput,
    cwd,
    shellCwd,
    family = Effect.succeed([]),
    ask,
  }: Parameters<HarnessGate["Service"]["preToolUse"]>[0]) {
    {
      const folder = cwd ?? shellCwd;
      // the app works on a branch in the project folder: no tool may open a second working folder
      if (toolName === "EnterWorktree" || toolName === WORKTREE_HANDOFF_TOOL) {
        return yield* refuseTool(threadId, toolName, "worktree", NO_WORKSPACE);
      }
      if (toolName === PULL_REQUEST_MERGE_TOOL) {
        return yield* refuseTool(threadId, toolName, "merge", OWNER_MERGE_ONLY);
      }
      if (toolName === ASK_TOOL) {
        const why = whyNotAsked(toolInput);
        return why === null ? undefined : yield* refuseTool(threadId, toolName, "signOff", why);
      }
      if (toolName === "Agent" || toolName === "Task") {
        const isolation =
          toolInput !== null && typeof toolInput === "object"
            ? (toolInput as Record<string, unknown>).isolation
            : undefined;
        return isolation === "worktree"
          ? yield* refuseTool(threadId, toolName, "worktree", NO_WORKSPACE)
          : undefined;
      }
      if (FILE_TOOLS.includes(toolName)) {
        const secret = yield* orUnread(
          "secrets",
          () => {
            if (secretFilePath(toolName, toolInput, input.home, shellCwd ?? cwd) !== undefined) {
              return OWNER_SECRET;
            }
            if (!READ_TOOLS.includes(toolName)) return undefined;
            const from = shellCwd ?? cwd ?? input.home;
            const read = readFile(toolInput);
            if (read === undefined && toolName !== "Grep") return undefined;
            const at = path.resolve(from, (read ?? ".").replace(/^~(?=\/|$)/, input.home));
            return (
              secretToRead(at, input.home) ??
              secretToRead(landing(at), input.home) ??
              (toolName === "Grep" ? secretToSearch(at, toolInput as Searched) : undefined)
            );
          },
          UNREAD_SECRETS,
        );
        if (secret === undefined) {
          const file = WRITE_TOOLS.includes(toolName) ? writtenFile(toolInput) : undefined;
          if (file === undefined) return undefined;
          const written = yield* orUnread(
            "file",
            () => fileOutside(file, workRoots(threadId, folder ?? input.home, shellCwd)),
            { file, change: UNREAD },
          );
          if (written === undefined) return undefined;
          const { never } = written.change;
          if (never !== undefined) return yield* refuseTool(threadId, toolName, "signOff", never);
          if (folder === undefined) return undefined;
          if (live.has(threadId)) {
            return yield* refuseTool(threadId, toolName, "outside", LIVE_STEP_WRITES);
          }
          return yield* askOwner(
            threadId,
            `${toolName} ${written.file}`,
            [],
            AS_IT_IS,
            written.change,
            ask,
          );
        }
        return yield* refuseTool(threadId, toolName, "secrets", secret);
      }
      // the tools that run shell text; a sub-agent's Bash calls reach this hook as `Bash`
      if (toolName !== "Bash" && toolName !== "Monitor") return undefined;
      const command = commandOf(toolInput);
      if (typeof command !== "string") {
        return yield* refuseTool(threadId, toolName, "noCommand", NO_COMMAND);
      }
      const unsandboxed =
        toolInput !== null &&
        typeof toolInput === "object" &&
        (toolInput as Record<string, unknown>).dangerouslyDisableSandbox === true;
      const secret = unsandboxed
        ? yield* orUnread(
            "secrets",
            () => unsandboxedSecretRefusal(command, input.home, shellCwd ?? cwd),
            UNREAD_SECRETS,
          )
        : undefined;
      if (secret !== undefined) return yield* refuseTool(threadId, toolName, "secrets", secret);
      return yield* request(
        threadId,
        toolName,
        command,
        folder,
        folder === undefined ? undefined : workRoots(threadId, folder, shellCwd),
        family,
        ask,
      );
    }
  });

  const cards = Effect.fn("HarnessGate.settingsCards")(function* () {
    const approved = yield* ledger.read(SETTINGS);
    const found: Array<SettingsCard> = [];
    for (const [folder, threadIds] of waitingSettings) {
      const sources = scan(folder, input.home);
      const digest = settingsDigest(folder, sources);
      if (sources.length === 0 || approved[folder] === digest) {
        waitingSettings.delete(folder);
        continue;
      }
      found.push({ folder, sources, seen: digest, threadIds: [...threadIds] });
    }
    return found;
  });

  return HarnessGate.of({
    preToolUse,
    revokeSession: Effect.fn("HarnessGate.revokeSession")((threadId: string) =>
      Effect.sync(() => void allows.delete(threadId)),
    ),
    holdSettings: Effect.fn("HarnessGate.holdSettings")(function* (
      threadId,
      cwd,
      ticketFolder,
      ticket = null,
      startedAt,
    ) {
      const folder = path.resolve(cwd);
      if (!started.has(threadId)) {
        since.set(threadId, startedAt ?? (yield* Clock.currentTimeMillis));
        tickets.set(threadId, ticket);
        noteBranch(threadId, folder);
        const inWorktrees = isTicketFolder(folder);
        const own = repositoryAt(folder, input.home);
        const strange =
          inWorktrees && own !== undefined && isAgents(workRoots(threadId, folder), own.folder);
        started.set(threadId, strange ? undefined : own);
        if (!strange) mainFolders.set(threadId, mainFolderOf(folder));
        if (ticketFolder) {
          linked.set(threadId, { from: folder, to: ticketFolder.projectFolder });
          const mains = new Set(ticketFolder.gitData.map(({ common }) => common));
          for (const copy of inWorktrees ? copiesIn(folder) : [])
            if (mains.has(repositoryAt(copy, input.home)?.folder ?? "")) noteCopy(threadId, copy);
        }
      }
      const sources = scan(folder, input.home);
      if (sources.length === 0) return;
      const approved = yield* ledger.read(SETTINGS);
      if (approved[folder] === settingsDigest(folder, sources)) return;
      const waiting = waitingSettings.get(folder) ?? new Set<string>();
      waiting.add(threadId);
      waitingSettings.set(folder, waiting);
      return yield* new HarnessSettingsPending({
        folder,
        paths: sources.map((source) => source.path),
      });
    }),
    trustCopy: Effect.fn("HarnessGate.trustCopy")((threadId: string, copy: string) =>
      Effect.sync(() => noteCopy(threadId, copy)),
    ),
    openLive: Effect.fn("HarnessGate.openLive")(function* (step: LiveCommands) {
      yield* live
        .open(step)
        .pipe(
          Effect.mapError(
            (cause) =>
              new HarnessGateError({ detail: "The live step could not be opened.", cause }),
          ),
        );
    }),
    closeLive: Effect.fn("HarnessGate.closeLive")((threadId: string) => live.close(threadId)),
    allowCommands: justAllowed.allow,
    endCommands: justAllowed.end,
    commandsLeft: justAllowed.left,
    commandsChanges: justAllowed.changes,
    liveFile: Effect.fn("HarnessGate.liveFile")((threadId: string) =>
      Effect.sync(() => live.file(threadId)),
    ),
    settingsCards: cards,
    approveSettings: Effect.fn("HarnessGate.approveSettings")(function* (folder, seen) {
      if (!waitingSettings.has(folder)) return "missing" as const;
      const sources = scan(folder, input.home);
      const digest = settingsDigest(folder, sources);
      if (sources.length > 0) {
        if (digest !== seen) return "stale" as const;
        const unread = sources.filter(isUnread).map((source) => source.path);
        if (unread.length > 0) {
          return yield* new HarnessGateError({
            detail: `This can't be approved: nobody can say what is in ${unread.join(", ")}. Take it away first.`,
          });
        }
        yield* updateLedger(SETTINGS, (approved) => {
          approved[folder] = digest;
        });
      }
      waitingSettings.delete(folder);
      return "done" as const;
    }),
    trust,
    distrust: Effect.fn("HarnessGate.distrust")(function* (tool, host) {
      const key = pairKey(tool, host);
      let found = false;
      yield* updateLedger(TRUSTED, (marks) => {
        found = key in marks;
        delete marks[key];
      });
      return found;
    }),
    noteHookRefusal: Effect.fn("HarnessGate.noteHookRefusal")(function* ({
      threadId,
      call,
      output,
    }) {
      const refusal = ownerHookRefusal(output);
      if (refusal === undefined) return;
      yield* log.append({
        threadId,
        command: "",
        hosts: [],
        status: "hook_refused",
        call,
        ...refusal,
      });
    }),
    report: Effect.fn("HarnessGate.report")(function* (days) {
      const now = yield* Clock.currentTimeMillis;
      return rulesReport(log.counted(), { days, now, hooksSince: log.hooksSince });
    }),
    snapshot: Effect.fn("HarnessGate.snapshot")(function* () {
      const current = stamp();
      return {
        // Lines from before kept a remote's short name, which says nothing.
        log: log
          .recent()
          .toReversed()
          .map((row) => ({ ...row, hosts: row.hosts.filter((host) => host !== "origin") })),
        trusted: [...(yield* trustedPairs())].toSorted().map((pair) => {
          const [tool = "", host = ""] = pair.split("|");
          return { tool, host };
        }),
        allows: [...allows].flatMap(([threadId, own]) =>
          [...own].flatMap(([pair, config]) => {
            const [tool = "", host = ""] = pair.split("|");
            return config === current ? [{ threadId, tool, host }] : [];
          }),
        ),
        settings: yield* cards(),
      };
    }),
  });
});

export const layer = Layer.effect(
  HarnessGate,
  Effect.gen(function* () {
    const config = yield* ServerConfig;
    const home = yield* HostProcess.HomeDirectory;
    const path = yield* Path.Path;
    return yield* makeGate({
      sshUser: path.join(home, ".ssh"),
      sshSystem: "/etc/ssh",
      home,
      logFile: path.join(config.stateDir, "harness-gate-log.jsonl"),
      worktreesDir: config.worktreesDir,
      tempDir: (yield* HostProcess.Environment).TMPDIR ?? "/tmp",
      runDir: yield* runFolder,
    });
  }),
).pipe(Layer.provide(keychainLedgerLayer));
