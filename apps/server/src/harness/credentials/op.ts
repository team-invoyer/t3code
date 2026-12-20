import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import * as ProcessRunner from "../../processRunner.ts";

// The 1Password CLI, always with an explicit argv and the one configured vault id. Its stdout
// carries the values, so stdout and stderr never reach a log, an error or a result: failures
// keep only a category.

const OP_VAULT_ID = /^[a-z0-9]{26}$/;
const OP_ITEM_ID = /^[a-z0-9]{26}$/;
const MAX_ITEMS = 200;

type OpFailureStatus = "op_unavailable" | "touch_id_refused" | "op_error";

export class OpFailure extends Schema.TaggedError<OpFailure>()("OpFailure", {
  status: Schema.Literals(["op_unavailable", "touch_id_refused", "op_error"]),
  stage: Schema.Literals(["config", "list", "get"]),
  code: Schema.NullOr(Schema.Number),
}) {
  override get message(): string {
    return `1Password ${this.stage} failed: ${this.status} (exit ${this.code ?? "none"}).`;
  }
}

export interface OpConfig {
  /** Absolute path to `op`; the server may run without the owner's shell PATH. */
  readonly opPath: string;
  readonly vaultId: string;
}

export interface LoadedItem {
  readonly id: string;
  readonly title: string;
  readonly urls: ReadonlyArray<string>;
  readonly username: Redacted.Redacted<string> | null;
  readonly password: Redacted.Redacted<string> | null;
  readonly totpSecret: Redacted.Redacted<string> | null;
}

const Vault = Schema.Struct({ id: Schema.String });
const Urls = Schema.optional(Schema.Array(Schema.Struct({ href: Schema.String })));
const ListedItem = Schema.Struct({ id: Schema.String, vault: Vault });
const decodeList = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(ListedItem)));
const FullItem = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  vault: Vault,
  urls: Urls,
  fields: Schema.optional(
    Schema.Array(
      Schema.Struct({
        type: Schema.optional(Schema.String),
        purpose: Schema.optional(Schema.String),
        value: Schema.optional(Schema.String),
      }),
    ),
  ),
});
const decodeItem = Schema.decodeUnknownOption(Schema.fromJsonString(FullItem));

/** Maps op's exit and stderr to a category. stderr is read here and dropped. */
const classifyOpFailure = (stderr: string): OpFailureStatus => {
  const text = stderr.toLowerCase();
  if (/dismissed|cancel|denied|authorization timeout|not authorized/.test(text)) {
    return "touch_id_refused";
  }
  if (/desktop app|1password app|connect|signed? in|no accounts?|locked|integration/.test(text)) {
    return "op_unavailable";
  }
  return "op_error";
};

const runOp = Effect.fn("OpCli.run")(function* (
  config: OpConfig,
  stage: OpFailure["stage"],
  args: ReadonlyArray<string>,
) {
  const runner = yield* ProcessRunner.ProcessRunner;
  // A spawn failure (op missing or not executable) is "unavailable", not a crash.
  const result = yield* runner
    .run({ command: config.opPath, args, timeout: "120 seconds", maxOutputBytes: 4 * 1024 * 1024 })
    .pipe(
      Effect.mapError(
        (cause) =>
          new OpFailure({
            status: cause._tag === "ProcessSpawnError" ? "op_unavailable" : "op_error",
            stage,
            code: null,
          }),
      ),
    );
  if (result.code !== 0 || result.timedOut) {
    return yield* new OpFailure({
      status: result.timedOut ? "touch_id_refused" : classifyOpFailure(result.stderr),
      stage,
      code: result.code,
    });
  }
  return result.stdout;
});

const toItem = (item: typeof FullItem.Type): LoadedItem => {
  const fields = item.fields ?? [];
  const value = (match: (field: (typeof fields)[number]) => boolean) => {
    const found = fields.find((field) => match(field) && (field.value ?? "") !== "");
    return found?.value === undefined ? null : Redacted.make(found.value);
  };
  return {
    id: item.id,
    title: item.title,
    urls: (item.urls ?? []).map((url) => url.href),
    username: value((field) => field.purpose === "USERNAME"),
    password: value((field) => field.purpose === "PASSWORD"),
    totpSecret: value((field) => field.type === "OTP"),
  };
};

/** Every Login item of the configured vault, values revealed. One Touch ID covers the burst. */
export const loadVault = Effect.fn("OpCli.loadVault")(function* (config: OpConfig) {
  // Not set up in Harness settings yet: the same answer as a missing `op`.
  if (config.opPath === "" || config.vaultId === "") {
    return yield* new OpFailure({ status: "op_unavailable", stage: "config", code: null });
  }
  if (!OP_VAULT_ID.test(config.vaultId) || !config.opPath.startsWith("/")) {
    return yield* new OpFailure({ status: "op_error", stage: "config", code: null });
  }
  const listed = decodeList(
    yield* runOp(config, "list", [
      "item",
      "list",
      "--vault",
      config.vaultId,
      "--categories",
      "Login",
      "--format",
      "json",
    ]),
  );
  if (listed._tag === "None") {
    return yield* new OpFailure({ status: "op_error", stage: "list", code: 0 });
  }
  const ids = listed.value
    .filter((item) => item.vault.id === config.vaultId && OP_ITEM_ID.test(item.id))
    .slice(0, MAX_ITEMS)
    .map((item) => item.id);
  const items: LoadedItem[] = [];
  for (const id of ids) {
    const decoded = decodeItem(
      yield* runOp(config, "get", [
        "item",
        "get",
        id,
        "--vault",
        config.vaultId,
        "--reveal",
        "--format",
        "json",
      ]),
    );
    // An item from any other vault is dropped, whatever op answered.
    if (decoded._tag === "Some" && decoded.value.vault.id === config.vaultId) {
      items.push(toItem(decoded.value));
    }
  }
  return items;
});

/** Ends op's app-integration session after a load; failure here changes nothing. */
export const signOut = Effect.fn("OpCli.signOut")(function* (config: OpConfig) {
  if (config.opPath === "") return;
  yield* runOp(config, "get", ["signout"]).pipe(Effect.ignore);
});
