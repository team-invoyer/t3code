// oxlint-disable t3code/no-untranslated-copy -- Sample Invoyer data standing in for the server until wiring (U14 P1).
import { harnessTaskCode } from "@t3tools/contracts/harnessTools";
import type { TicketDetail, TicketSummary } from "@t3tools/contracts/tickets";

import { HarnessSourceError, type HarnessSource } from "./harnessSource";

// shortcut: typed sample data until the coordinator wires the RPC-backed source (U14 P1).

const project = (id: number, name: string) => ({ id, name });
const KASDAR = project(41, "kasdar");
const NORD = project(12, "nordpresta");
const BRC = project(7, "BRC");

const summary = (
  code: string,
  title: string,
  stage: number,
  stageLabel: string,
  owner: { id: number; name: string },
  extra: Partial<TicketSummary> = {},
): TicketSummary => ({
  code,
  title,
  stage,
  stageLabel,
  blockedReason: null,
  project: owner,
  severityLabel: "Normal",
  dailyStatusLabel: "Planned",
  finished: false,
  ...extra,
});

const TODAY: ReadonlyArray<TicketSummary> = [
  summary("KAS-042", "Marketplace buyer journey", 7, "Ready for testing", KASDAR, {
    severityLabel: "High",
  }),
  summary("NORD-121", "Omniva parcel terminals module · release prep", 2, "Scoped", NORD),
  summary("BRC-118", "Supplier price import retries", 6, "In development", BRC),
  summary("KAS-051", "Seller payouts", 13, "Blocked", KASDAR, {
    blockedReason: "3 parked questions",
  }),
  summary(
    "GRD-008",
    "Garden booking reminder email",
    12,
    "Verified live",
    project(9, "Garden booking"),
    {
      finished: true,
      dailyStatusLabel: "Done",
    },
  ),
];

const detail = (ticket: TicketSummary): TicketDetail => ({
  ...ticket,
  status: null,
  parentCode: null,
  gameplan: null,
  scope: null,
  acceptanceCriteria: null,
  testQaPlan: null,
  flowchart: null,
  estimatedHours: null,
  loggedHours: null,
  handoff: { blocks: [], parked: [], deviations: [], nextAction: null },
});

const FOLDERS: Record<number, string> = {
  41: "~/Code/kasdar",
  7: "~/Code/brc",
  9: "~/Code/garden-booking",
};

const notFound = (code: string) =>
  new HarnessSourceError("not-found", `Invoyer has no task ${code}.`);

const findTicket = (raw: string) => {
  const code = harnessTaskCode(raw);
  if (code === null) throw new HarnessSourceError("invalid", `"${raw}" is not a task code.`);
  const ticket = TODAY.find((entry) => entry.code === code);
  if (ticket === undefined) throw notFound(code);
  return ticket;
};

const resolved = <T>(run: () => T): Promise<T> => {
  try {
    return Promise.resolve(run());
  } catch (error) {
    return Promise.reject(error);
  }
};

const confirmed = (message: string, code: string | null = null) => ({
  outcome: "confirmed" as const,
  message,
  code,
});

export const mockHarnessSource: HarnessSource = {
  today: () => Promise.resolve(TODAY),
  ticket: (code) => resolved(() => detail(findTicket(code))),
  invoyerProjects: () =>
    Promise.resolve([KASDAR, BRC, NORD, project(9, "Garden booking"), project(3, "Webstrum site")]),
  createTask: () => Promise.resolve(confirmed("Created.", "NORD-130")),
  createSubtask: (input) => Promise.resolve(confirmed("Created.", `${input.parentCode}-8`)),

  sessionPreview: (code) =>
    resolved(() => {
      const ticket = findTicket(code);
      return {
        code: ticket.code,
        title: ticket.title,
        stage: ticket.stage,
        stageLabel: ticket.stageLabel,
        blockedReason: ticket.blockedReason,
        project: ticket.project,
        folder: ticket.project === null ? null : (FOLDERS[ticket.project.id] ?? null),
      };
    }),
  runningSession: (code) =>
    Promise.resolve(code.toUpperCase() === "BRC-118" ? "thread-brc-118" : null),
  startSession: (code) => Promise.resolve({ threadId: `thread-${code.toLowerCase()}` }),
  continueSession: (code) =>
    Promise.resolve({
      threadId: `thread-${code.toLowerCase()}`,
      reopened: code.toUpperCase() === "BRC-118",
    }),
  coordinators: () =>
    Promise.resolve([{ code: "BRC-118", threadId: "thread-brc-118", state: "working" }]),
  openSession: () => {},

  projects: () =>
    Promise.resolve({
      root: "~/Code",
      projects: [
        {
          invoyerProjectId: 41,
          name: "kasdar",
          folder: "~/Code/kasdar",
          linked: true,
          runningSessions: 2,
          choices: [],
        },
        {
          invoyerProjectId: 7,
          name: "BRC",
          folder: "~/Code/brc",
          linked: true,
          runningSessions: 1,
          choices: [],
        },
        {
          invoyerProjectId: 9,
          name: "Garden booking",
          folder: "~/Code/garden-booking",
          linked: true,
          runningSessions: 0,
          choices: [],
        },
        {
          invoyerProjectId: 12,
          name: "nordpresta",
          folder: "~/Code/nordpresta",
          linked: false,
          runningSessions: 0,
          choices: [{ folder: "~/Code/nordpresta", existing: false }],
        },
        {
          invoyerProjectId: 3,
          name: "Webstrum site",
          folder: "~/Code/webstrum",
          linked: false,
          runningSessions: 0,
          choices: [
            { folder: "~/Code/webstrum", existing: true },
            { folder: "~/Code/webstrum-site-2", existing: false },
          ],
        },
      ],
    }),
  linkProject: (invoyerProjectId, folder) =>
    Promise.resolve({
      invoyerProjectId,
      name: "nordpresta",
      folder: folder ?? "~/Code/nordpresta",
      linked: true,
      runningSessions: 0,
      choices: [],
    }),
  unlinkProject: () => Promise.resolve({ stoppedSessions: 2 }),
  folderSessions: (folder) =>
    Promise.resolve(
      folder === "~/Code/kasdar"
        ? [
            {
              threadId: "t1",
              title: "KAS-042 · main · Chrome",
              branch: "feature/KAS-042-buyer-journey",
            },
            { threadId: "t2", title: "KAS-042 · unit U4", branch: "feature/KAS-042-u4" },
          ]
        : [],
    ),

  queueRows: () =>
    Promise.resolve([
      {
        code: "AKM-001",
        title: "iOS MVP",
        project: "akountable.me",
        stage: 6,
        folder: "~/Code/akountable-me",
        queueable: true,
        reason: "Coding start recorded · unit 3 of 4 next",
      },
      {
        code: "NORD-121",
        title: "Synonym groups for storefront search",
        project: "nordsearch",
        stage: 5,
        folder: "~/Code/nordsearch",
        queueable: true,
        reason: "Coding start recorded today",
      },
      {
        code: "KAS-042",
        title: "Marketplace buyer journey",
        project: "kasdar",
        stage: 13,
        folder: "~/Code/kasdar",
        queueable: false,
        reason: "Blocked: 7 parked questions wait for you",
      },
      {
        code: "GRD-008",
        title: "Supplier price import",
        project: "grida-soft",
        stage: 2,
        folder: null,
        queueable: false,
        reason: "No coding start recorded: still in brainstorm",
      },
    ]),
  queueStart: (_date, codes) =>
    Promise.resolve(
      codes.map((code) => ({
        code,
        status: "started" as const,
        reason: "Started.",
        threadId: `thread-${code}`,
      })),
    ),
  queueRuns: () =>
    Promise.resolve([
      { date: "2026-12-18", code: "AKM-001", title: "iOS MVP", threadId: "thread-akm" },
    ]),

  board: () =>
    Promise.resolve([
      {
        ticket: "AKM-001",
        coordinatorThreadId: "thread-akm",
        units: [
          {
            id: "u4",
            title: "U4 · Push notifications",
            branch: "akm-001/u4-push",
            column: "working",
            note: "working",
          },
          {
            id: "u3",
            title: "U3 · Paywall screen",
            branch: "akm-001/u3-paywall",
            column: "done",
            note: "46 tests green",
          },
          {
            id: "u2",
            title: "U2 · Sign in with Apple",
            branch: "akm-001/u2-apple",
            column: "merged",
            note: "merged",
          },
        ],
      },
      {
        ticket: "ISM-071",
        coordinatorThreadId: "thread-ism",
        units: [
          {
            id: "i2",
            title: "U2 · Filters",
            branch: "ism-071/u2-filters",
            column: "parked",
            note: "Should an empty search show recent lessons or nothing?",
          },
          {
            id: "i1",
            title: "U1 · Index sync job",
            branch: "ism-071/u1-sync",
            column: "merged",
            note: "merged",
          },
        ],
      },
    ]),

  scheduled: () =>
    Promise.resolve([
      {
        taskId: "s1",
        title: "Morning ticket triage",
        prompt: "List which tickets need my answer first.",
        enabled: true,
        code: "NORD-100",
        state: "on",
        note: null,
        seen: "a1",
        nextRunAt: "2026-12-19T08:30:00.000Z",
        lastRunError: null,
      },
      {
        taskId: "s2",
        title: "Weekly smoke of checkout",
        prompt:
          "Open https://staging.kasdar.lt/checkout with headless Playwright. Add the test product to the cart, go to the payment step and stop before paying. Report each step as PASS or FAIL with a screenshot. Change no data and send no e-mail.",
        enabled: false,
        code: "KAS-042",
        state: "waiting",
        note: null,
        seen: "9c41e0a2",
        nextRunAt: null,
        lastRunError: null,
      },
      {
        taskId: "s3",
        title: "Nightly dependency audit",
        prompt: "Run cargo audit and report new advisories.",
        enabled: false,
        code: "INVOYER-021",
        state: "switchedOff",
        note: "Switched off: this task changed after you approved it. Read it again before switching it on.",
        seen: "77b1",
        nextRunAt: null,
        lastRunError: null,
      },
      {
        taskId: "s4",
        title: "Clean old worktrees",
        prompt: "Remove merged worktrees.",
        enabled: false,
        code: null,
        state: "needsCode",
        note: null,
        seen: null,
        nextRunAt: null,
        lastRunError: null,
      },
    ]),
  scheduledView: () => Promise.resolve("5d2f"),
  scheduledApprove: () => Promise.resolve(),
  scheduledRevoke: () => Promise.resolve(),

  drafts: () =>
    Promise.resolve([
      {
        id: "d1",
        ticketCode: "BRC-2497",
        threadId: "thread-brc",
        label: "Status update",
        text: "Labas, Loreta. Pokalbių langas jau veikia gyvai: klientai gali rašyti iš bet kurio puslapio, o žinutės ateina į jūsų el. paštą.",
        createdAt: "2026-12-19T09:14:00.000Z",
        unconfirmedAt: null,
        seen: "draft-seen-d1",
      },
      {
        id: "d2",
        ticketCode: "GRD-008",
        threadId: "thread-grd",
        label: "Estimate",
        text: "Sveiki, Tomai. Tiekėjų kainų importas: 4,5 val.",
        createdAt: "2026-12-19T09:40:00.000Z",
        // Its last post went out unconfirmed: the owner checks Invoyer first.
        unconfirmedAt: "2026-12-19T09:50:00.000Z",
        seen: "draft-seen-d2",
      },
    ]),
  approveDraft: () => Promise.resolve(confirmed("Posted.")),
  discardDraft: () => Promise.resolve(),

  runCommands: () =>
    Promise.resolve({
      commands: [
        {
          id: "c1",
          project: "akountable.me",
          name: "dev server",
          command: "npm run dev",
          address: "akm.test:5173",
          heavy: false,
          status: "running",
          startedAt: "2026-12-19T08:02:00.000Z",
          exitCode: null,
          error: null,
        },
        {
          id: "c2",
          project: "tutoring",
          name: "pest suite",
          command: "php artisan test --parallel --processes=4",
          address: null,
          heavy: true,
          status: "running",
          startedAt: "2026-12-19T09:20:00.000Z",
          exitCode: null,
          error: null,
        },
        {
          id: "c3",
          project: "invoyer-rs",
          name: "api server",
          command: "cargo watch -x run",
          address: "localhost:8088",
          heavy: false,
          status: "failed",
          startedAt: "2026-12-19T07:40:00.000Z",
          exitCode: 101,
          error: null,
        },
      ],
      environment: {
        lockFile: "/tmp/claude-501/pest-full-suite.lock",
        lockHeld: true,
        mailCount: 4,
        mailUrl: "http://127.0.0.1:8026",
      },
    }),
  startRun: () => Promise.resolve(),
  stopRun: () => Promise.resolve(),
  runLog: () => Promise.resolve(["VITE ready in 312 ms", "Local: http://akm.test:5173/"]),

  search: (query) =>
    Promise.resolve(
      query.trim().length < 2
        ? []
        : [
            {
              threadId: "t-ism",
              title: "ISM-071 coordinator",
              ticketCode: "ISM-071",
              archived: false,
              matches: 14,
              excerpt: { before: "…syncs lessons into ", match: query, after: " on save…" },
            },
            {
              threadId: "t-nord",
              title: "Search engine spike",
              ticketCode: "NORD-118",
              archived: true,
              matches: 3,
              excerpt: null,
            },
          ],
    ),

  archived: () =>
    Promise.resolve([
      {
        threadId: "a1",
        title: "BRC-2497 coordinator",
        ticketCode: "BRC-2497",
        ticketTitle: "Loreta chat widget",
        archivedAt: "2026-12-15",
      },
      {
        threadId: "a2",
        title: "U1 Widget embed",
        ticketCode: "BRC-2497",
        ticketTitle: "Loreta chat widget",
        archivedAt: "2026-12-12",
      },
      {
        threadId: "a3",
        title: "Search engine spike",
        ticketCode: "NORD-118",
        ticketTitle: "Search engine spike",
        archivedAt: "2026-12-09",
      },
      {
        threadId: "a4",
        title: "Scratch notes",
        ticketCode: null,
        ticketTitle: null,
        archivedAt: "2026-12-01",
      },
    ]),
  unarchive: () => Promise.resolve(),
  oldHarnessArchive: () =>
    Promise.resolve({
      sessions: [
        {
          oldId: 42,
          ticketCode: "KAS-031",
          title: "Checkout totals",
          state: 6,
          createdAt: "2026-12-08",
        },
      ],
      nextCursor: null,
      total: 1,
    }),
};
