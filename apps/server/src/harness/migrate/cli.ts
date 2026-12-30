import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as References from "effect/References";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as GlobalFlag from "effect/cli/GlobalFlag";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import { projectLocationFlags, resolveCliAuthConfig } from "../../cli/config.ts";
import * as ServerConfig from "../../config.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ManagedPolicy from "../../policy/ManagedPolicy.ts";
import * as ProcessRunner from "../../processRunner.ts";
import { acquireServerOwnership } from "../../serverOwnership.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as AccountRouter from "../accounts/AccountRouter.ts";
import { HarnessImportError, importHarness, readOldHarness } from "./importHarness.ts";

// A CLI command, not an RPC: it runs once, with the owner at the terminal to answer the Keychain
// prompts, while the app is quit, so the account store and the database have a single writer.

const sourceFlag = Flag.String("source").pipe(
  Flag.withDescription("A copy of old Harness's app.sqlite, inside the backup folder."),
);
const applyFlag = Flag.Boolean("apply").pipe(
  Flag.withDescription("Write the import. Without it, only counts are printed."),
  Flag.withDefault(false),
);
const backupFlag = Flag.String("backup").pipe(
  Flag.withDescription(
    "The backup folder, ~/Backups/<project>/INVR-595-<date>/. Needed with --apply.",
  ),
  Flag.optional,
);

const refuse = (detail: string) => Effect.fail(new HarnessImportError({ detail }));

export const importHarnessCommand = Command.make("import-harness", {
  ...projectLocationFlags,
  source: sourceFlag,
  apply: applyFlag,
  backup: backupFlag,
}).pipe(
  Command.withDescription(
    "Import accounts, scheduled tasks (switched off) and archived sessions from old Harness, once.",
  ),
  Command.withHandler(
    Effect.fn("importHarness.command")(function* (flags) {
      const logLevel = yield* GlobalFlag.LogLevel;
      const config = yield* resolveCliAuthConfig(flags, logLevel);
      const path = yield* Path.Path;
      const home = yield* HostProcess.HomeDirectory;
      const source = path.resolve(flags.source);
      const backup = Option.map(flags.backup, (dir) => path.resolve(dir) + path.sep);
      const inside = (file: string, dir: string) => file.startsWith(path.resolve(dir) + path.sep);

      if (inside(source, path.join(home, "Library/Application Support/invoyer-claude"))) {
        return yield* refuse(
          "Read a copy of the old database in the backup folder, not the live one.",
        );
      }
      if (inside(config.dbPath, path.join(home, ".t3"))) {
        return yield* refuse(
          `Refusing to import into ${config.dbPath}: that is the live T3 Code install.`,
        );
      }
      if (flags.apply && (Option.isNone(backup) || !source.startsWith(backup.value))) {
        return yield* refuse("With --apply, --source must be the copy inside the --backup folder.");
      }

      const oldHarness = yield* readOldHarness(source);
      const counts = yield* Effect.gen(function* () {
        const settings = yield* (yield* ServerSettings.ServerSettingsService).getSettings;
        return yield* importHarness({
          source: oldHarness,
          apply: flags.apply,
          backupPath: Option.getOrNull(backup),
          fallbackModel: settings.defaultModelSelection,
        });
      }).pipe(
        Effect.provide(
          AccountRouter.layer.pipe(
            Layer.provideMerge(
              ServerSettings.layer.pipe(
                Layer.provide(Layer.merge(ServerSecretStore.layer, ManagedPolicy.layer)),
              ),
            ),
            // Built after the ownership lock below, like the project command.
            Layer.provideMerge(SqlitePersistence.layerConfig),
          ),
        ),
        (run) =>
          acquireServerOwnership(config.serverRuntimeStatePath).pipe(
            Effect.catchTags({
              ServerAlreadyRunningError: () =>
                refuse("Quit Harness first: the import needs the app stopped."),
            }),
            Effect.andThen(run),
            Effect.scoped,
          ),
        Effect.provide(
          Layer.mergeAll(ProcessRunner.layer, ServerConfig.layer(config)).pipe(
            Layer.provide(Layer.succeed(References.MinimumLogLevel, config.logLevel)),
          ),
        ),
      );
      yield* Console.log(counts);
    }),
  ),
);
