import {
  HARNESS_TEST_CHECKS_MAX,
  HARNESS_TEST_PICTURES_MAX,
  HARNESS_TEST_VERSION,
  type HarnessTest,
  type HarnessTestCheck,
  HarnessTestCheckState,
  type HarnessTestInput,
  type HarnessTestLive,
  type HarnessTestPicture,
  HarnessTestPictureFile,
  type HarnessTestRecord,
  type HarnessTestSecurity,
  type HarnessTestSimulator,
  HarnessTestState,
} from "@t3tools/contracts/harnessTests";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { maskTokens } from "../gate/maskSecrets.ts";

// A record is an agent's file: each part of it is taken for what it is or left out, so one odd
// field neither hides the test nor gets through as something else.

export interface ParsedTest extends Pick<HarnessTest, "state" | "updatedAt" | "record"> {
  /** When it began: a ticket's newest test is the one that began last. */
  readonly startedAt: string;
  /** What a live step's chat saw of a ticket of another computer: no test of the ticket. */
  readonly liveCheck: boolean;
}

type Fields = Readonly<Record<string, unknown>>;

const TEXT_CHARS = 2000;
const ADDRESS_CHARS = 2000;
const NOTES_MAX = 5;
const LIVE_STEPS_MAX = 20;
const OPEN_FINDINGS_MAX = 20;

const isState = Schema.is(HarnessTestState);
const isCheckState = Schema.is(HarnessTestCheckState);
const isPictureFile = Schema.is(HarnessTestPictureFile);

const isFields = (value: unknown): value is Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const text = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  // Masked before the cut, which could split a token.
  const shown = Array.from(maskTokens(value.trim())).slice(0, TEXT_CHARS).join("");
  return shown === "" ? null : shown;
};
const list = <A>(value: unknown, max: number, read: (entry: unknown) => A | null): Array<A> =>
  (Array.isArray(value) ? value : [])
    .map(read)
    .filter((entry): entry is Awaited<A> & NonNullable<A> => entry !== null)
    .slice(0, max);
const texts = (value: unknown, max = NOTES_MAX) => list(value, max, text);
const count = (value: unknown): number | null =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
const time = (value: unknown): string | null => {
  const at = typeof value === "string" ? DateTime.make(value) : Option.none();
  return Option.isNone(at) ? null : DateTime.formatIso(at.value);
};
const hash = (value: unknown): string | null =>
  typeof value === "string" && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(value) ? value : null;
/** The owner's browser opens it, so nothing but a web page, and without a sign-in in it. */
const webAddress = (value: unknown): string | null => {
  if (typeof value !== "string" || !URL.canParse(value)) return null;
  const url = new URL(value);
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  url.username = "";
  url.password = "";
  return url.href.length > ADDRESS_CHARS ? null : maskTokens(url.href);
};
const pictureFile = (value: unknown) => (isPictureFile(value) ? value : null);

const check = (value: unknown): HarnessTestCheck | null =>
  isFields(value) && isCheckState(value.state)
    ? {
        n: count(value.n) ?? 0,
        title: text(value.title) ?? "",
        state: value.state,
        note: text(value.note),
        picture: pictureFile(value.picture),
        tries: count(value.tries) ?? 0,
      }
    : null;

const picture = (value: unknown): HarnessTestPicture | null => {
  const file = isFields(value) ? pictureFile(value.file) : null;
  if (!isFields(value) || file === null) return null;
  const { side } = value;
  return {
    file,
    caption: text(value.caption) ?? "",
    pair: text(value.pair),
    side: side === "before" || side === "now" ? side : null,
  };
};

const live = (value: unknown): HarnessTestLive | null => {
  if (!isFields(value)) return null;
  const { state } = value;
  if (state !== "good" && state !== "owed" && state !== "bad") return null;
  return {
    state,
    from: text(value.from),
    note: text(value.note),
    owed: texts(value.owed),
    at: time(value.at),
  };
};

/** `device` and `app` reach the tools that start it: neither can read as one of their options. */
const simulator = (value: unknown): HarnessTestSimulator | null => {
  if (!isFields(value)) return null;
  const { platform, device, app } = value;
  if (platform !== "ios" && platform !== "android") return null;
  if (typeof device !== "string" || !/^\w[\w .():-]{0,99}$/u.test(device)) return null;
  if (typeof app !== "string" || !/^\w[\w.-]{0,199}$/u.test(app)) return null;
  return { platform, device, name: text(value.name) ?? device, app };
};

/** One with an open finding is open, whatever it calls itself. */
const security = (value: unknown, commit: unknown): HarnessTestSecurity | null => {
  if (!isFields(value)) return null;
  const { state, by } = value;
  if (state !== "clear" && state !== "open" && state !== "notRun") return null;
  const open = list(value.open, OPEN_FINDINGS_MAX, (finding) =>
    isFields(finding)
      ? { severity: text(finding.severity) ?? "", title: text(finding.title) ?? "" }
      : null,
  );
  return {
    state: state === "clear" && open.length > 0 ? "open" : state,
    by: by === "codex" || by === "claude" ? by : null,
    found: count(value.found) ?? 0,
    fixed: count(value.fixed) ?? 0,
    open,
    known: count(value.known) ?? 0,
    note: text(value.note),
    ...(text(commit) === null ? {} : { commit: text(commit)! }),
  };
};

const NEEDS = ["signIn", "serverAccess"] as const;

const readRecord = (written: Fields, startedAt: string): HarnessTestRecord => {
  const { address, installer, pullRequest, liveJob } = written;
  const url = isFields(address) ? webAddress(address.url) : null;
  const file = isFields(installer) ? text(installer.file) : null;
  const number = isFields(pullRequest) ? count(pullRequest.number) : null;
  return {
    title: text(written.title) ?? "",
    repo: text(written.repo),
    branch: text(written.branch),
    computer: text(written.computer),
    startedAt,
    readyAt: time(written.readyAt),
    screen: written.screen !== false,
    noScreenReason: text(written.noScreenReason),
    // One that does not say so takes the second OK.
    risky: written.risky !== false,
    riskReasons: texts(written.riskReasons),
    checks: list(written.checks, HARNESS_TEST_CHECKS_MAX, check),
    pictures: list(written.pictures, HARNESS_TEST_PICTURES_MAX, picture),
    faultsFixed: count(written.faultsFixed) ?? 0,
    // "About 0 minutes" says nothing.
    minutes: count(written.minutes) || null,
    ask: list(written.ask, NOTES_MAX, (line) => {
      const act = isFields(line) ? text(line.do) : null;
      return isFields(line) && act !== null ? { do: act, see: text(line.see) ?? "" } : null;
    }),
    address: isFields(address) && url !== null ? { url, account: text(address.account) } : null,
    noAddressReason: text(written.noAddressReason),
    installer:
      isFields(installer) && file !== null ? { file, version: text(installer.version) } : null,
    simulator: simulator(written.simulator),
    decided: texts(written.decided),
    notTested: texts(written.notTested),
    rejected: texts(written.rejected),
    security: security(written.security, written.securityCommit),
    goesLive: text(written.goesLive),
    pullRequest:
      isFields(pullRequest) && number !== null && number > 0
        ? { number, url: webAddress(pullRequest.url) }
        : null,
    commit: hash(written.commit),
    tree: hash(written.tree),
    base: text(written.base),
    live: live(written.live),
    liveJob: isFields(liveJob)
      ? {
          steps: texts(liveJob.steps, LIVE_STEPS_MAX),
          checks: texts(liveJob.checks, LIVE_STEPS_MAX),
          needs: NEEDS.filter((need) => [liveJob.needs].flat().includes(need)),
        }
      : null,
  };
};

/** `result.json` of the run `at`, or null when it is not that run's record. */
export function parseTest(
  json: string,
  at: HarnessTestInput,
  /** For a record that says no time itself. */
  writtenAt: string,
): ParsedTest | null {
  let written: unknown;
  try {
    written = JSON.parse(json);
  } catch {
    return null;
  }
  if (!isFields(written) || typeof written.version !== "number") return null;
  if (written.ticket !== at.ticket || written.run !== at.run) return null;
  const startedAt = time(written.startedAt) ?? writtenAt;
  const state = isState(written.state) ? written.state : null;
  return {
    state,
    startedAt,
    updatedAt: time(written.updatedAt) ?? writtenAt,
    liveCheck: written.liveCheck === true,
    record:
      written.version === HARNESS_TEST_VERSION && state !== null
        ? readRecord(written, startedAt)
        : null,
  };
}
