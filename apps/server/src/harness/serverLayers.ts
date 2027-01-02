import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import { HarnessPushSettings } from "@t3tools/contracts/settings";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { ServerConfig } from "../config.ts";
import * as IssueTrackerHostLive from "../issue/IssueTrackerHostLive.ts";
import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import * as TaskFolderStore from "../workspace/TaskFolderStore.ts";
import * as AccountLogins from "./accounts/AccountLogins.ts";
import { AccountRouter } from "./accounts/AccountRouter.ts";
import * as OpenAiAccount from "./accounts/OpenAiAccount.ts";
import * as Keychain from "./accounts/keychain.ts";
import { KEYCHAIN_SIGNING } from "./accounts/keychainSigning.ts";
import * as ChromeMirror from "./chrome/ChromeMirror.ts";
import * as CredentialsService from "./credentials/CredentialsService.ts";
import * as ExtensionBridge from "./credentials/extensionBridge.ts";
import * as HarnessGate from "./gate/HarnessGate.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as CopySetup from "./repositories/copySetup.ts";
import * as GoneBranch from "./repositories/goneBranch.ts";
import * as TicketCopies from "./repositories/TicketCopies.ts";
import { loadPushConfig } from "./push/config.ts";
import * as PushEvents from "./push/events.ts";
import * as HarnessPush from "./push/HarnessPush.ts";
import { phoneSession } from "./push/phoneSession.ts";
import { macIdleSeconds } from "./push/macIdle.ts";
import * as PushTransport from "./push/transport.ts";
import * as ProjectFolders from "./projects/ProjectFolders.ts";
import * as ProjectRepositories from "./projects/ProjectRepositories.ts";
import * as ProjectWorkspacesLive from "./projects/workspacesLive.ts";
import * as HarnessRuns from "./runs/HarnessRuns.ts";
import * as NightQueue from "./scheduled/NightQueue.ts";
import { LEDGER_ITEM as SEAL_LEDGER_ITEM, SealCheck, SealLedger } from "./scheduled/sealLedger.ts";
import * as SealedTasks from "./scheduled/SealedTasks.ts";
import * as NextSteps from "./steps/NextSteps.ts";
import * as BaseChanges from "./tickets/BaseChanges.ts";
import * as ClaudeReach from "./units/ClaudeReach.ts";
import { layerUnitEnds } from "./units/delegation.ts";
import * as EngineLive from "./units/engineLive.ts";
import { HarnessEngine, HarnessEngineError } from "./units/HarnessEngine.ts";
import { isInstalled, runFolder } from "./runFolder.ts";
import * as HeldAnswers from "./tests/HeldAnswers.ts";
import * as InvoyerStatus from "./invoyerStatus/InvoyerStatus.ts";
import * as LiveRuns from "./tests/LiveRuns.ts";
import * as LiveSteps from "./tests/LiveSteps.ts";
import * as Supervisor from "./units/Supervisor.ts";
import * as UnitBoard from "./units/UnitBoard.ts";
import * as UnitMerges from "./units/UnitMerges.ts";

// The Harness services server.ts provides, built from T3's config and settings.

const keychainHelperPath = Effect.gen(function* () {
  const config = yield* ServerConfig;
  const path = yield* Path.Path;
  return path.join(config.baseDir, "bin", "harness-keychain");
});

/**
 * The installed server's Keychain lock: once the owner installs the helper signed for the team in
 * `keychainSigning.ts` at `~/.harness/bin/harness-keychain`, every Harness item goes through it.
 * Until then (and on any dev or test server) the Keychain stays on `security`, unlocked.
 */
export const layerKeychainLock = Layer.unwrap(
  Effect.gen(function* () {
    if (!(yield* isInstalled)) return Layer.empty;
    const lock = yield* Keychain.resolveKeychainLock(yield* keychainHelperPath, KEYCHAIN_SIGNING);
    return lock === null ? Layer.empty : Layer.succeed(Keychain.KeychainLock, lock);
  }),
);

/**
 * The owner's `~/.harness/keychain-relock` or `keychain-unlock`, run before the gate and ledgers.
 * After an unlock the helper is set aside (`.disabled`) and this start runs unlocked.
 */
const layerKeychainRequests = Layer.unwrap(
  Effect.gen(function* () {
    if (!(yield* isInstalled)) return Layer.empty;
    const config = yield* ServerConfig;
    const path = yield* Path.Path;
    const fileSystem = yield* FileSystem.FileSystem;
    const router = yield* AccountRouter;
    const relockFile = path.join(config.baseDir, "keychain-relock");
    const unlockFile = path.join(config.baseDir, "keychain-unlock");
    const handle = Effect.gen(function* () {
      const requested = {
        relock: yield* fileSystem.exists(relockFile),
        unlock: yield* fileSystem.exists(unlockFile),
      };
      if (!requested.relock && !requested.unlock) return Layer.empty;
      if ((yield* Keychain.KeychainLock).trustedApp === null) {
        yield* Effect.logError("Resolver Keychain request needs the signed helper, which is off", {
          requested,
        });
        return Layer.empty;
      }
      const tokens = (yield* router.list())
        .filter((account) => account.kind === "token")
        .map((account) => account.id);
      const { action, outcome } = yield* Keychain.runKeychainRequest(requested, [
        Keychain.LEDGER_KEY_ITEM,
        ...HarnessGate.GATE_LEDGER_ITEMS,
        SEAL_LEDGER_ITEM,
        ...tokens,
      ]);
      yield* Effect.logInfo("Resolver Keychain request", { action, outcome });
      if (action === "refused" || Object.values(outcome).includes("failed")) return Layer.empty;
      if (action === "relock") yield* fileSystem.remove(relockFile);
      if (action !== "unlock") return Layer.empty;
      const helper = yield* keychainHelperPath;
      yield* fileSystem.rename(helper, `${helper}.disabled`);
      yield* fileSystem.remove(unlockFile);
      return Layer.succeed(Keychain.KeychainLock, Keychain.UNLOCKED);
    });
    return yield* handle.pipe(
      Effect.catchCause((cause) =>
        Effect.logError("Resolver Keychain request failed", cause).pipe(Effect.as(Layer.empty)),
      ),
    );
  }),
);

/** The installed server listens where the native host looks. */
const credentialsSocketPath = Effect.gen(function* () {
  const path = yield* Path.Path;
  return path.join(yield* runFolder, "credentials.sock");
});

/**
 * The 1Password bridge and the Chrome mirror over one native-host socket. `op` path and vault id
 * are read from settings on every vault load.
 */
export const layerCredentials = Layer.unwrap(
  Effect.gen(function* () {
    const settings = yield* ServerSettingsService;
    const opConfig = settings.getSettings.pipe(
      Effect.map((current) => ({
        opPath: current.harnessOpPath,
        vaultId: current.harnessVaultId,
      })),
      Effect.orElseSucceed(() => ({ opPath: "", vaultId: "" })),
    );
    const socketPath = yield* credentialsSocketPath;
    const secretPath = ExtensionBridge.secretFilePath(
      yield* HostProcess.HomeDirectory,
      yield* HostProcess.Environment,
    );
    const bridge = ExtensionBridge.layerUnixSocket(socketPath, secretPath).pipe(
      // No socket (path too long, folder not writable): fills answer extension_unavailable.
      Layer.catchCause((cause) =>
        Layer.unwrap(
          Effect.logWarning("Resolver credentials socket unavailable", cause).pipe(
            Effect.as(ExtensionBridge.layerUnavailable),
          ),
        ),
      ),
    );
    return Layer.mergeAll(CredentialsService.layer(opConfig), ChromeMirror.layer).pipe(
      Layer.provide(bridge),
    );
  }),
);

const NO_PUSH_SETTINGS = Schema.decodeSync(HarnessPushSettings)({});

/**
 * Phone alerts: APNs and FCM keys from Harness settings or env, read again for every alert, so
 * a key the owner adds takes effect without a restart. Devices are this host's own.
 */
export const layerPush = Layer.unwrap(
  Effect.gen(function* () {
    const settings = yield* ServerSettingsService;
    const identity = yield* ServerEnvironmentIdentity;
    const env = yield* HostProcess.Environment;
    const home = yield* HostProcess.HomeDirectory;
    const fileSystem = yield* FileSystem.FileSystem;
    const config = settings.getSettings.pipe(
      Effect.map((current) => current.harnessPush),
      Effect.orElseSucceed(() => NO_PUSH_SETTINGS),
      Effect.flatMap((current) => loadPushConfig(current, env, home)),
      Effect.provideService(FileSystem.FileSystem, fileSystem),
    );
    const sql = yield* SqlClient.SqlClient;
    const session = (id: string) =>
      phoneSession(id).pipe(Effect.provideService(SqlClient.SqlClient, sql));
    return HarnessPush.layer({ config, environmentId: identity.getEnvironmentId, session }).pipe(
      Layer.provide(PushTransport.layer),
    );
  }),
);

/** Filled by `layerRuntime` once T3's orchestration exists; the engine port waits for it. */
class EngineBinding extends Context.Service<
  EngineBinding,
  Deferred.Deferred<HarnessEngine["Service"]>
>()("t3/harness/serverLayers/EngineBinding") {}

const ENGINE_WAIT = "30 seconds";

/**
 * The supervisor and the unit board sit above the Claude adapter and the MCP service, which
 * the engine drives in turn; the port breaks that cycle by binding the engine after startup.
 */
const layerEnginePort = Layer.effectContext(
  Effect.gen(function* () {
    const bound = yield* Deferred.make<HarnessEngine["Service"]>();
    const engine = Deferred.await(bound).pipe(
      Effect.timeoutOption(ENGINE_WAIT),
      Effect.flatMap(
        Option.match({
          onNone: () =>
            Effect.fail(
              new HarnessEngineError({ operation: "bind", detail: "the engine is not running" }),
            ),
          onSome: Effect.succeed,
        }),
      ),
    );
    const port = HarnessEngine.of({
      sendMessage: Effect.fn("HarnessEngine.sendMessage")(function* (input) {
        return yield* (yield* engine).sendMessage(input);
      }),
      replaceNote: Effect.fn("HarnessEngine.replaceNote")(function* (input) {
        return yield* (yield* engine).replaceNote(input);
      }),
      reopenSession: Effect.fn("HarnessEngine.reopenSession")(function* (threadId) {
        return yield* (yield* engine).reopenSession(threadId);
      }),
      closeSession: Effect.fn("HarnessEngine.closeSession")(function* (input) {
        return yield* (yield* engine).closeSession(input);
      }),
      startRolledThread: Effect.fn("HarnessEngine.startRolledThread")(function* (input) {
        return yield* (yield* engine).startRolledThread(input);
      }),
      whyNoStart: Effect.fn("HarnessEngine.whyNoStart")(function* () {
        return yield* (yield* engine).whyNoStart();
      }),
      stopThread: Effect.fn("HarnessEngine.stopThread")(function* (threadId) {
        return yield* (yield* engine).stopThread(threadId);
      }),
      launchUnit: Effect.fn("HarnessEngine.launchUnit")(function* (unit) {
        return yield* (yield* engine).launchUnit(unit);
      }),
      startTicketSession: Effect.fn("HarnessEngine.startTicketSession")(function* (input) {
        return yield* (yield* engine).startTicketSession(input);
      }),
      startLiveStep: Effect.fn("HarnessEngine.startLiveStep")(function* (input) {
        return yield* (yield* engine).startLiveStep(input);
      }),
      ticketCoordinators: Effect.fn("HarnessEngine.ticketCoordinators")(function* () {
        return yield* (yield* engine).ticketCoordinators();
      }),
      continueTicketSession: Effect.fn("HarnessEngine.continueTicketSession")(function* (input) {
        return yield* (yield* engine).continueTicketSession(input);
      }),
      notifyOwner: Effect.fn("HarnessEngine.notifyOwner")(function* (item) {
        return yield* (yield* engine).notifyOwner(item);
      }),
      withdrawOwnerNotice: Effect.fn("HarnessEngine.withdrawOwnerNotice")(function* (topic) {
        return yield* (yield* engine).withdrawOwnerNotice(topic);
      }),
      cutStanding: Effect.fn("HarnessEngine.cutStanding")(function* (cut) {
        return yield* (yield* engine).cutStanding(cut);
      }),
      lastFailedRun: Effect.fn("HarnessEngine.lastFailedRun")(function* (threadId) {
        return yield* (yield* engine).lastFailedRun(threadId);
      }),
      continueCut: Effect.fn("HarnessEngine.continueCut")(function* (cut, reason) {
        return yield* (yield* engine).continueCut(cut, reason);
      }),
      releaseCut: Effect.fn("HarnessEngine.releaseCut")(function* (cut) {
        return yield* (yield* engine).releaseCut(cut);
      }),
      ticketFolder: Effect.fn("HarnessEngine.ticketFolder")(function* (threadId) {
        return yield* (yield* engine).ticketFolder(threadId);
      }),
      linkedTickets: Effect.fn("HarnessEngine.linkedTickets")(function* (threadId) {
        return yield* (yield* engine).linkedTickets(threadId);
      }),
      mainRepositories: Effect.fn("HarnessEngine.mainRepositories")(function* (threadId) {
        return yield* (yield* engine).mainRepositories(threadId);
      }),
      projectFolder: Effect.fn("HarnessEngine.projectFolder")(function* (id) {
        return yield* (yield* engine).projectFolder(id);
      }),
    });
    return Context.make(HarnessEngine, port).pipe(Context.add(EngineBinding, bound));
  }),
);

/**
 * Above the runtime: the gate and the supervisor hooks the Claude adapter reads, the board
 * `delegate_task` asks, and the seal check scheduled runs pass. Needs the account router.
 */
export const layerSupervision = Supervisor.layer.pipe(
  // T3's restore reads it, below the runtime.
  Layer.merge(GoneBranch.layer),
  Layer.provideMerge(UnitBoard.layer),
  Layer.provide(ClaudeReach.layer),
  Layer.provideMerge(layerEnginePort),
  Layer.merge(HarnessGate.layer),
  Layer.merge(SealCheck.layer),
  // T3's launch reads it, below the runtime.
  Layer.merge(CopySetup.layer.pipe(Layer.provide(ProcessRunner.layer))),
  // The Keychain ledger is the installed server's: a dev server's settle would drop its seals.
  Layer.provideMerge(
    Layer.unwrap(
      Effect.map(isInstalled, (installed) =>
        installed ? SealLedger.layerKeychain : SealLedger.layerMemory,
      ),
    ),
  ),
  Layer.provideMerge(layerKeychainRequests),
);

/**
 * Inside the runtime: binds the engine, watches seals and unit ends, keeps the night queue, and
 * links Invoyer projects to folders (T3 projects rooted there), owns Run & preview's processes,
 * and keeps every chat's next step. Its services serve the RPCs too.
 */
export const layerRuntime = Layer.mergeAll(
  Layer.effectDiscard(
    Effect.gen(function* () {
      const bound = yield* EngineBinding;
      yield* Deferred.succeed(bound, yield* EngineLive.make);
    }),
  ),
  SealedTasks.layer,
  NightQueue.layer,
  layerUnitEnds,
  HarnessRuns.layer,
  UnitMerges.layer,
  Layer.merge(
    PushEvents.layer(macIdleSeconds).pipe(Layer.provide(ProcessRunner.layer)),
    InvoyerStatus.layer.pipe(Layer.provide(IssueTrackerHostLive.layer)),
  ).pipe(Layer.provideMerge(NextSteps.layer)),
  AccountLogins.layer,
  OpenAiAccount.layer,
  TicketCopies.layerTidyArchived,
).pipe(
  Layer.provideMerge(Layer.merge(LiveSteps.layer, HeldAnswers.layer)),
  Layer.provideMerge(BaseChanges.layer),
  Layer.provideMerge(LiveRuns.layer),
  Layer.provideMerge(
    TicketCopies.layer.pipe(Layer.provide(Layer.merge(ProcessRunner.layer, ProjectionStore.layer))),
  ),
  Layer.provideMerge(
    ProjectFolders.layer.pipe(
      Layer.provide(ProjectWorkspacesLive.layer.pipe(Layer.provide(ProjectionStore.layer))),
    ),
  ),
  Layer.provideMerge(ProjectRepositories.layer.pipe(Layer.provide(TaskFolderStore.layer))),
);
