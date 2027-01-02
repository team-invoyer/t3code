import { RegistryContext } from "@effect/atom-react";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  EnvironmentId,
  ProjectId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2GetTurnItemResult } from "@t3tools/contracts/orchestrationV2";
import type { HarnessAskedQuestions } from "@t3tools/contracts/harnessQuestions";
import type { HarnessTestState } from "@t3tools/contracts/harnessTests";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type { TicketDetail } from "@t3tools/contracts/tickets";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { use, useRef, useState, type ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { BackgroundThreadContext, HiddenThreadContext } from "~/components/chat/backgroundThread";
import type { ChatComposerHandle } from "~/components/chat/ChatComposer";
import { WorkspaceTitlebarControls } from "~/components/chat/PanelLayoutControls";
import { ComposerPendingUserInputPanel } from "~/components/chat/ComposerPendingUserInputPanel";
import { usePasteToFocusComposer } from "~/components/chat/usePasteToFocusComposer";
import { removeLocalStorageItem } from "~/hooks/useLocalStorage";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { useDictationSubmissionShortcut } from "~/speech/useDictationSubmissionShortcut";
import { assetEnvironment } from "~/state/assets";
import { environmentProjects } from "~/state/projects";
import type { TurnItemDetailSource } from "~/state/queries";
import { environmentSession } from "~/state/session";
import { environmentThreadShells } from "~/state/threads";
import { chatGitStatusAtom, vcsEnvironment } from "~/state/vcs";

import { toastManager } from "~/components/ui/toast";

import { act, fakeTimers, render, type Screen } from "../../../../test/render";
import { openTicketRail } from "../../../../test/ticketRail";
import { HarnessSessionView, TICKET_RAIL_KEY } from "./HarnessSessionFrame";
import {
  useHarnessSession,
  type HarnessSessionInfo,
  type MergeOutcome,
  type HeadOutcome,
  type ThreadMerge,
  type SessionPanel,
  type SessionTicket,
  type SessionTest,
} from "./sessionData";
import type { SessionTab } from "./SessionHeader";
import { SessionQuestionsView, type SessionQuestions } from "./SessionQuestionsTab";

const ticket: TicketDetail = {
  code: "JKLM-596",
  title: "Harness hello",
  stage: 1,
  stageLabel: "Not started",
  blockedReason: null,
  status: null,
  project: { id: 3, name: "invoyer-admin" },
  parentCode: null,
  gameplan: null,
  scope: "<p>Say hello from the harness admin page.</p>",
  acceptanceCriteria: null,
  testQaPlan: null,
  flowchart: null,
  estimatedHours: null,
  loggedHours: null,
  handoff: { blocks: [], parked: [], deviations: [], nextAction: null },
};

const session: HarnessSessionInfo = {
  environmentId: EnvironmentId.make("env-1"),
  ticketCode: "JKLM-596",
  ticketTitle: "Harness hello",
  branch: "chore/JKLM-596-harness-hello",
  pullRequest: null,
};

const loaded: SessionTicket = {
  ticket,
  ticketError: null,
  comments: [],
  commentsError: null,
  onPost: () => Promise.resolve({ kind: "confirmed" }),
};

/** One request; an answer of null was dismissed, undefined is still open. */
const asked = (
  minute: number,
  question: string,
  answer: string | null | undefined,
  picture?: string,
): HarnessAskedQuestions => ({
  threadId: ThreadId.make("thread-1"),
  threadTitle: "JKLM-596 Harness hello",
  ticketCode: "JKLM-596",
  requestId: RuntimeRequestId.make(`request-${minute}`),
  status: answer === undefined ? "pending" : answer === null ? "closed" : "answered",
  askedAt: new Date(2026, 11, 22, 10, minute).toISOString(),
  questions: [{ id: "q", header: "Testing", question, options: ["Pass", "Feedback"] }],
  answers: typeof answer === "string" ? { q: answer } : null,
  answeredAt: typeof answer === "string" ? new Date(2026, 11, 22, 11, minute).toISOString() : null,
  ...(picture === undefined ? {} : { pictureItemId: TurnItemId.make(picture) }),
});
const questionsOf = (
  rows: ReadonlyArray<HarnessAskedQuestions>,
  truncated = false,
): SessionQuestions => ({ list: { rows: rows.toReversed(), truncated }, error: null });

const frame = (
  options: {
    readonly session?: HarnessSessionInfo;
    readonly ticket?: SessionTicket;
    readonly questions?: SessionQuestions;
    readonly pictures?: TurnItemDetailSource;
    readonly answerBox?: boolean;
    readonly startTab?: SessionTab;
    readonly merge?: ThreadMerge | null;
    readonly test?: SessionTest;
    readonly chat?: ReactNode;
    readonly viewKey?: string;
    readonly panel?: SessionPanel;
  } = {},
) => (
  <HarnessSessionView
    viewKey={options.viewKey ?? "env-1:thread-1"}
    session={options.session ?? session}
    ticket={options.ticket ?? loaded}
    answerBox={options.answerBox ?? false}
    renderQuestions={(tab) => (
      <SessionQuestionsView
        tab={tab}
        {...(options.questions ?? questionsOf([]))}
        environmentId={options.pictures && session.environmentId}
        {...(options.pictures && { source: options.pictures })}
      />
    )}
    startTab={options.startTab}
    merge={options.merge ?? null}
    test={options.test ?? { state: undefined, commandsLeft: false }}
    panel={options.panel ?? { open: false, shortcutLabel: null, onToggle: () => {} }}
  >
    {options.chat ?? <div />}
  </HarnessSessionView>
);

/** The button of a testing step; its name also holds the step's number, time and answer. */
const stepRow = (screen: Screen, title: string) =>
  screen.getByRole("button", { name: title, exact: false });

const PIXEL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

interface SizedPicture {
  readonly item: string;
  readonly width: number;
  readonly height: number;
  readonly unreadable?: true;
}

/** Chrome pictures as the server hands them out; an address ends in its item. "gone" fails. */
const chromePictures = (...pictures: ReadonlyArray<string | SizedPicture>) => {
  const sizes = new Map(
    pictures.flatMap((picture) =>
      typeof picture === "string" ? [] : [[picture.item, picture] as const],
    ),
  );
  const items = pictures.map((picture) => (typeof picture === "string" ? picture : picture.item));
  const asset = (item: string) => {
    const size = sizes.get(item);
    if (size === undefined) return { relativeUrl: `${PIXEL}#${item}` };
    const { width, height, unreadable } = size;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"/>`;
    return {
      relativeUrl: `data:image/svg+xml,${unreadable ? "" : encodeURIComponent(svg)}#${item}`,
      imageDimensions: { width, height },
    };
  };
  const threadId = ThreadId.make("thread-1");
  const { environmentId } = session;
  const details = new Map(
    items.map((item) => [
      item,
      Atom.make(
        AsyncResult.success({
          item: {
            id: item,
            threadId,
            type: "dynamic_tool",
            toolName: "mcp__claude-in-chrome__computer",
            // The first image is not the last one Claude saw.
            output: [
              { type: "image", mimeType: "image/png" },
              { type: "image", mimeType: "image/png" },
            ],
          },
        } as never),
      ),
    ]),
  );
  const connection = environmentSession.preparedConnectionAtom(environmentId);
  const gone = Atom.make(
    AsyncResult.failure<OrchestrationV2GetTurnItemResult, Error>(Cause.fail(new Error("gone"))),
  );
  const source = vi.fn<TurnItemDetailSource>(({ itemId }) => details.get(itemId) ?? gone);
  const registry = AtomRegistry.make({
    initialValues: [
      Atom.initialValue(
        connection,
        AsyncResult.success(Option.some({ httpBaseUrl: "http://environment.test" } as never)),
        { skipInitialRun: true },
      ),
      ...items.map((item) =>
        Atom.initialValue(
          assetEnvironment.createUrl({
            environmentId,
            input: {
              resource: {
                _tag: "tool-output-image",
                threadId,
                itemId: TurnItemId.make(item),
                index: 1,
              },
            },
          }),
          AsyncResult.success({ ...asset(item), expiresAt: Number.MAX_SAFE_INTEGER }),
          { skipInitialRun: true },
        ),
      ),
    ],
  });
  // Its value goes away while nothing reads it, and only a drawn picture does.
  registry.mount(connection);
  return Object.assign(registry, {
    source,
    /** The items asked for, each once, in order. */
    asked: () => [...new Set(source.mock.calls.map(([target]) => String(target.itemId)))],
    [Symbol.dispose]: () => registry.dispose(),
  });
};

/** The Testing tab with its pictures, as high as the window. */
const testingTab = (
  pictures: ReturnType<typeof chromePictures>,
  rows: ReadonlyArray<HarnessAskedQuestions>,
  truncated = false,
) => (
  <RegistryContext value={pictures}>
    <div className="flex h-dvh flex-col">
      {frame({
        startTab: "testing",
        pictures: pictures.source,
        questions: questionsOf(rows, truncated),
      })}
    </div>
  </RegistryContext>
);

/** Sizes the window for one test: the run list starts folded in a narrow one. */
const sized = async (width: number, height = 900) => {
  const before = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(width, height);
  return { [Symbol.asyncDispose]: () => page.viewport(before.width, before.height) };
};

const passedSteps = (count: number) =>
  Array.from({ length: count }, (_, index) =>
    asked(index, `smoke-step 3f9a2c1e ${index + 1}/60 Step ${index + 1}`, "Pass"),
  );

/** Its place as plain numbers: a DOMRect has no keys of its own, so toEqual finds any two equal. */
const box = (element: Element) => {
  const { left, top, right, bottom, width, height } = element.getBoundingClientRect();
  return { left, top, right, bottom, width, height };
};
const runList = (screen: Screen) => screen.container.querySelector("[data-harness-testing-list]")!;
const pictureOf = (screen: Screen, n: number) =>
  screen.getByRole("button", { name: `Preview Step ${n}: the page as Claude saw it` });

const withPr: HarnessSessionInfo = {
  ...session,
  pullRequest: {
    number: 42,
    state: "open",
    headBranch: "chore/JKLM-596-harness-hello",
    baseBranch: "main",
  },
};
const atStage = (stage: number): SessionTicket => ({ ...loaded, ticket: { ...ticket, stage } });
const parkedAt = (stage: number): SessionTicket => ({
  ...loaded,
  ticket: { ...ticket, stage, handoff: { ...ticket.handoff, parked: ["Which colour?"] } },
});

/** The row of T3's chat with its panel open, whose corner holds the panel's controls. */
const OpenPanelRow = () => (
  <div className="relative flex min-h-0 flex-1 overflow-hidden">
    <WorkspaceTitlebarControls
      showMaximizeControl
      rightPanelOpen
      animationsActive={false}
      maximized={false}
      onToggleMaximized={() => {}}
      maximizeShortcutLabel={null}
    >
      <button type="button" className="size-7" aria-label="Terminal" />
      <button type="button" className="size-7" aria-label="Close panel" />
    </WorkspaceTitlebarControls>
    <div data-chat-column="">The answer box</div>
  </div>
);

/** What the pull request's host said just now. */
const headAt = (headSha: string, baseBranch = "main") =>
  ({ ok: true, host: "github.com", repository: "example/shop", baseBranch, headSha }) as const;

describe("Session frame", () => {
  it("keeps the ticket rail closed until the owner opens it, then as they left it in every chat", async () => {
    using _choice = { [Symbol.dispose]: () => localStorage.removeItem(TICKET_RAIL_KEY) };
    const rail = (screen: Screen) => screen.container.querySelector("aside");
    const button = (screen: Screen) => screen.getByRole("button", { name: "Ticket", exact: true });
    {
      await using screen = await render(frame(), { router: false });
      await expect.element(button(screen)).toHaveAttribute("aria-pressed", "false");
      expect(rail(screen)).toBeNull();
      await button(screen).click();
      await expect.element(button(screen)).toHaveAttribute("aria-pressed", "true");
      expect(rail(screen)?.textContent).toContain("Say hello from the harness admin page.");
      await screen.rerender(frame({ viewKey: "env-1:thread-2" }));
      expect(rail(screen)).not.toBeNull();
    }
    // The app starts again.
    await using screen = await render(frame({ viewKey: "env-1:thread-3" }), { router: false });
    expect(rail(screen)).not.toBeNull();
    await button(screen).click();
    expect(rail(screen)).toBeNull();
    await screen.rerender(frame());
    expect(rail(screen)).toBeNull();
  });

  it.each([
    ["blocked", "Ticket · blocked", atStage(13)],
    ["blocked", "Ticket · blocked", parkedAt(13)],
    ["waiting", "Ticket · parked questions wait", parkedAt(6)],
    [undefined, "Ticket", atStage(6)],
  ])("a closed rail's button tells what its Status tab would: %s", async (kind, name, shown) => {
    using _choice = { [Symbol.dispose]: () => localStorage.removeItem(TICKET_RAIL_KEY) };
    await using screen = await render(frame({ ticket: shown }), { router: false });
    const button = screen.getByRole("button", { name, exact: true });
    await expect.element(button).toBeVisible();
    const dots = () =>
      [...screen.container.querySelectorAll<HTMLElement>("[data-status-dot]")].map((dot) => [
        dot.closest("button")?.getAttribute("role") ?? "button",
        dot.dataset.statusDot,
      ]);
    const told = kind === undefined ? [] : [["button", kind]];
    expect(dots()).toEqual(told);
    // Testing never shows the rail.
    await screen.getByRole("tab", { name: "Testing" }).click();
    expect(dots()).toEqual(told);
    await screen.getByRole("tab", { name: "Chat" }).click();
    await button.click();
    // The open rail says it itself.
    expect(dots()).toEqual(kind === undefined ? [] : [["tab", kind]]);
    await expect.element(screen.getByRole("button", { name: "Ticket", exact: true })).toBeVisible();
  });

  it.each([
    [570, "closed"],
    [710, "closed"],
    [1010, "closed"],
    [1170, "closed"],
    [1170, "open"],
  ])(
    "every control in the corner can be clicked beside an open panel, %s px wide, rail %s",
    async (width, rail) => {
      using _rail = rail === "open" ? openTicketRail() : null;
      await using _size = await sized(width);
      const ticketTitle = "Marketplace buyer journey for returning customers";
      await using screen = await render(
        <div className="flex h-dvh flex-col">
          {frame({
            session: { ...withPr, ticketTitle },
            ticket: atStage(8),
            panel: { open: true, shortcutLabel: "⌥⌘B", onToggle: () => {} },
            chat: <OpenPanelRow />,
          })}
        </div>,
      );
      const button = (name: string) => screen.getByRole("button", { name });
      for (const [name, control] of Object.entries({
        code: screen.getByRole("heading", { name: session.ticketCode }),
        testing: screen.getByRole("tab", { name: "Testing" }),
        ticket: button("Ticket"),
        panel: button("Toggle right panel"),
        maximize: button("Maximize panel"),
        terminal: button("Terminal"),
        close: button("Close panel"),
      })) {
        const { left, right, top, bottom } = box(control.element());
        for (const x of [left + 2, right - 2]) {
          const hit = document.elementFromPoint(x, (top + bottom) / 2);
          expect(control.element().contains(hit), `${name} at ${x}`).toBe(true);
        }
      }
    },
  );

  it("leads to the ticket in Invoyer, and only to its start page while nobody knows where it is", async () => {
    using _rail = openTicketRail();
    const url = "https://invoyer.cloud/projects/a?ticket=b";
    await using screen = await render(
      frame({ ticket: { ...loaded, ticket: { ...ticket, url } } }),
      { router: false },
    );
    const links = () =>
      [...screen.container.querySelectorAll('a[target="_blank"]')].map((link) =>
        link.getAttribute("href"),
      );
    await expect
      .element(screen.getByRole("link", { name: "Open in Invoyer", exact: true }))
      .toHaveAttribute("href", url);
    expect(links()).toEqual([url, url]);
    await screen.rerender(frame());
    expect(links()).toEqual(["https://invoyer.cloud/"]);
    // Another computer says what it likes.
    const elsewhere = "https://invoyer.cloud.evil.example/login";
    await screen.rerender(frame({ ticket: { ...loaded, ticket: { ...ticket, url: elsewhere } } }));
    expect(links()).toEqual(["https://invoyer.cloud/"]);
  });

  it("shows no panel controls over the answer box on Interview, where the panel is hidden", async () => {
    await using screen = await render(
      frame({ startTab: "interview", answerBox: true, chat: <OpenPanelRow /> }),
    );
    await expect.element(screen.getByText("The answer box")).toBeVisible();
    await expect.element(screen.getByLabelText("Close panel")).not.toBeVisible();
  });

  it.each([
    [274, false],
    [304, true],
  ])("a composer %s px wide has room for the context window: %s", async (width, shown) => {
    const chat = (
      <div className="@container/composer-surface" style={{ width }}>
        <span data-composer-secondary-trait="">1M</span>
      </div>
    );
    await using screen = await render(frame({ chat }));
    const label = screen.getByText("1M").element();
    expect(label.getClientRects().length > 0).toBe(shown);
  });

  /** The frame with a panel that opens and closes, as T3's store does it. */
  function WithPanel() {
    const [open, setOpen] = useState(false);
    return frame({
      ticket: atStage(6),
      panel: { open, shortcutLabel: "⌥⌘B", onToggle: () => setOpen(!open) },
      chat: open ? <p>The panel</p> : null,
    });
  }

  it("opens and closes the right panel from one place, on the chat only", async () => {
    await using _size = await sized(1400);
    await using screen = await render(<WithPanel />);
    const button = screen.getByRole("button", { name: "Toggle right panel" });
    const closed = box(button.element());
    const ticketButton = screen.getByRole("button", { name: "Ticket" });
    expect(closed.height).toBe(box(ticketButton.element()).height);
    await button.click();
    await expect.element(screen.getByText("The panel")).toBeVisible();
    await expect.element(button).toHaveAttribute("aria-pressed", "true");
    expect(box(button.element())).toEqual(closed);

    await screen.getByRole("tab", { name: "Testing" }).click();
    await expect.element(button).toBeDisabled();
    await expect.element(button).toHaveAttribute("aria-pressed", "false");
    await screen.getByRole("tab", { name: "Chat" }).click();
    await button.click();
    await expect.element(screen.getByText("The panel")).not.toBeInTheDocument();
  });

  it("shows only the one opened last where panel and ticket rail leave the chat no room", async () => {
    using _rail = openTicketRail();
    await using _size = await sized(1090);
    await using screen = await render(<WithPanel />);
    const panel = screen.getByRole("button", { name: "Toggle right panel" });
    const ticketButton = screen.getByRole("button", { name: "Ticket", exact: true });
    const rail = screen.getByRole("tab", { name: "Status" });
    await expect.element(rail).toBeVisible();

    await panel.click();
    await expect.element(rail).not.toBeInTheDocument();
    await expect.element(ticketButton).toHaveAttribute("aria-pressed", "false");
    // The owner's choice for the rail stays, so it is back once the panel is closed.
    await panel.click();
    await expect.element(rail).toBeVisible();

    await panel.click();
    await ticketButton.click();
    await expect.element(rail).toBeVisible();
    await expect.element(panel).toHaveAttribute("aria-pressed", "false");

    await page.viewport(1110, 900);
    await panel.click();
    await expect.element(panel).toHaveAttribute("aria-pressed", "true");
    await expect.element(rail).toBeVisible();
  });

  it("shows the session's own branch and ticket, with no PR or ship action it does not have", async () => {
    using _rail = openTicketRail();
    await using screen = await render(frame(), { router: false });
    await expect.element(screen.getByText("Say hello from the harness admin page.")).toBeVisible();
    const header = screen.container.querySelector("[data-harness-session-header]")!;
    expect(header.textContent).toContain("chore/JKLM-596-harness-hello");
    expect(header.textContent).not.toContain("PR #");
    expect(screen.container.querySelector("[data-harness-shipping-bar]")).toBeNull();
    expect(screen.container.textContent).not.toContain("Merge and ship");
    expect(screen.container.textContent).not.toContain("linden");
  });

  it("highlights the delivery stage the ticket is at", async () => {
    using _rail = openTicketRail();
    await using screen = await render(frame(), { router: false });
    const strip = screen.container.querySelector("[data-harness-delivery-strip]")!;
    await expect.element(screen.getByText("Say hello from the harness admin page.")).toBeVisible();
    expect(strip.querySelector("[data-current]")?.textContent).toBe("Scoping");
    expect(strip.textContent).not.toContain("Testing");
    expect(screen.container.querySelector("aside")?.textContent).not.toContain("In testing");
  });

  it.each([
    [1, "Scoping·Verified live"],
    [7, "Scoping·Coding·Verified live"],
    [9, "Scoping·Testing·Verified live"],
    [12, "Scoping·Verified live"],
    [13, "Scoping·Verified live"],
  ])("puts one dot between the delivery stages it names at stage %i", async (stage, expected) => {
    await using screen = await render(frame({ ticket: atStage(stage) }), { router: false });
    const strip = screen.container.querySelector("[data-harness-delivery-strip]");
    expect(strip?.textContent).toBe(expected);
  });

  it.each([
    ["testing", "[data-smoke-step]"],
    ["interview", "[data-harness-question] time"],
  ] as const)("shows times on %s in the chosen time format", async (startTab, selector) => {
    using _settings = {
      [Symbol.dispose]: () => __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS),
    };
    const questions = questionsOf([asked(1, "smoke-step 3f9a2c1e 1/1 Step 1", "Pass")]);
    const shown = async (timestampFormat: "12-hour" | "24-hour") => {
      __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, timestampFormat });
      await using screen = await render(frame({ startTab, questions }), { router: false });
      return [...screen.container.querySelectorAll(selector)].map((row) => row.textContent);
    };
    const times = [...(await shown("24-hour")), ...(await shown("12-hour"))];
    const half = times.length / 2;
    expect(half).toBeGreaterThan(0);
    for (const time of times.slice(0, half)) expect(time).toMatch(/1[01]:01(?!\s[AP]M)/);
    for (const time of times.slice(half)) expect(time).toMatch(/1[01]:01\sAM/);
  });

  it("lists the session's testing run with each step's answer", async () => {
    await using screen = await render(
      frame({
        startTab: "testing",
        questions: questionsOf([
          asked(1, "smoke-step 3f9a2c1e 1/3 Step 1", "Pass"),
          asked(3, "smoke-step 3f9a2c1e 2/3 Step 2", "Label cut off"),
          asked(5, "smoke-step 3f9a2c1e 3/3 Step 3", null),
        ]),
      }),
      { router: false },
    );
    await expect.element(screen.getByText("Run 3f9a2c1e")).toBeVisible();
    const rows = [...screen.container.querySelectorAll("[data-smoke-step]")];
    expect(rows.map((row) => row.getAttribute("data-state"))).toEqual([
      "pass",
      "feedback",
      "pending",
    ]);
    expect(rows[1]?.textContent).toContain("Label cut off");
    expect(screen.container.textContent).not.toContain("No testing run yet");
  });

  it("shows every run of the session, newest first, each with its own answers and sign-off", async () => {
    await using screen = await render(
      frame({
        startTab: "testing",
        questions: questionsOf([
          asked(1, "smoke-step aaaaaaaa 1/2 Cart opens", "Pass"),
          asked(3, "smoke-step aaaaaaaa 2/2 Logo shows", "Logo is old"),
          asked(5, "smoke-pass 111111111111", "Not now"),
          asked(7, "smoke-step bbbbbbbb 1/1 Logo is new", "Pass"),
          asked(9, "smoke-pass 222222222222", "Yes, PASS"),
        ]),
      }),
      { router: false },
    );
    await expect.element(screen.getByText("Run aaaaaaaa")).toBeVisible();
    const runs = [...screen.container.querySelectorAll("[data-harness-testing-run]")];
    expect(
      runs.map((run) => [
        run.getAttribute("data-harness-testing-run"),
        [...run.querySelectorAll("[data-smoke-step]")].map((step) =>
          step.getAttribute("data-state"),
        ),
        run.querySelector("[data-harness-testing-signoff]")?.textContent,
      ]),
    ).toEqual([
      ["bbbbbbbb", ["pass"], "Signed off 222222222222 · You confirmed the PASS."],
      ["aaaaaaaa", ["pass", "feedback"], "Sign-off 111111111111 · You did not confirm the PASS."],
    ]);
    expect(runs[1]?.textContent).toContain("Logo is old");
    expect(runs[0]?.textContent).not.toContain("Logo is old");
  });

  it("shows the page Claude saw before the step it asks, and another step's on a click", async () => {
    await using _window = await sized(1440);
    using pictures = chromePictures("shot-1", "shot-3");
    await using screen = await render(
      testingTab(pictures, [
        asked(1, "smoke-step 3f9a2c1e 1/4 Cart opens", "Pass", "shot-1"),
        asked(3, "smoke-step 3f9a2c1e 2/4 Total adds up", "Pass"),
        asked(5, "smoke-step 3f9a2c1e 3/4 Order is placed", undefined, "shot-3"),
      ]),
      { router: false },
    );
    const region = (n: number) =>
      screen.getByRole("region", { name: `Step ${n} · last picture before the question` });
    const image = (n: number) =>
      region(n).getByAltText(`Step ${n}: the page as Claude saw it`, { exact: true });
    await expect.element(image(3)).toHaveAttribute("src", `${PIXEL}#shot-3`);
    expect(pictures.asked()).toEqual(["shot-3"]);
    expect(pictures.source).toHaveBeenLastCalledWith({
      threadId: "thread-1",
      itemId: "shot-3",
      revision: "request-5",
    });
    await expect.element(pictureOf(screen, 3)).toBeVisible();
    {
      // The picture fills the tab, so a tooltip with its name would lie over the session header.
      using _timers = fakeTimers();
      const tooltip = () => document.querySelector('[data-slot="tooltip-popup"]');
      const picture = pictureOf(screen, 3).element() as HTMLElement;
      picture.focus();
      await vi.advanceTimersByTimeAsync(5_000);
      expect(tooltip()).toBeNull();
      picture.blur();
      await userEvent.hover(picture);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(tooltip()).toBeNull();
    }

    await stepRow(screen, "Cart opens").click();
    await expect.element(image(1)).toHaveAttribute("src", `${PIXEL}#shot-1`);
    await expect.element(region(3)).not.toBeInTheDocument();

    await stepRow(screen, "Total adds up").click();
    await expect.element(region(2).getByText("No picture")).toBeVisible();
    expect(pictures.asked()).toEqual(["shot-3", "shot-1"]);
    // Nothing was asked for the fourth step yet, so there is nothing to open.
    await expect.element(stepRow(screen, "Not asked yet")).not.toBeInTheDocument();
  });

  it.each([
    [
      "jumps to the next step once it is asked",
      [
        asked(3, "smoke-step 3f9a2c1e 2/3 Total adds up", "Pass", "shot-2"),
        asked(5, "smoke-step 3f9a2c1e 3/3 Order is placed", undefined, "shot-3"),
      ],
      3,
      "shot-3",
    ],
    [
      "jumps to the same step once it is asked again",
      [
        asked(3, "smoke-step 3f9a2c1e 2/3 Total adds up", "One cent off", "shot-2"),
        asked(5, "smoke-step 3f9a2c1e 2/3 Total adds up", undefined, "shot-2-again"),
      ],
      2,
      "shot-2-again",
    ],
    [
      "stays on the clicked step while only an answer came in",
      [asked(3, "smoke-step 3f9a2c1e 2/3 Total adds up", "Pass", "shot-2")],
      1,
      "shot-1",
    ],
    [
      "stays on the clicked step while the run asks for its sign-off",
      [
        asked(3, "smoke-step 3f9a2c1e 2/3 Total adds up", "Pass", "shot-2"),
        asked(5, "smoke-pass 111111111111", undefined),
      ],
      1,
      "shot-1",
    ],
    [
      "stays on the clicked step while the run asks about production",
      [
        asked(3, "smoke-step 3f9a2c1e 2/3 Total adds up", "Pass", "shot-2"),
        asked(5, "prod-smoke-pass 111111111111", undefined),
      ],
      1,
      "shot-1",
    ],
  ])("%s", async (_name, later, step, shot) => {
    await using _window = await sized(1440);
    using pictures = chromePictures("shot-1", "shot-2", "shot-2-again", "shot-3");
    const first = asked(1, "smoke-step 3f9a2c1e 1/3 Cart opens", "Pass", "shot-1");
    await using screen = await render(
      testingTab(pictures, [
        first,
        asked(3, "smoke-step 3f9a2c1e 2/3 Total adds up", undefined, "shot-2"),
      ]),
      { router: false },
    );
    await expect.element(pictureOf(screen, 2)).toHaveAttribute("src", `${PIXEL}#shot-2`);
    await stepRow(screen, "Cart opens").click();
    await pictureOf(screen, 1).click();
    const large = page.getByRole("dialog").getByRole("img");
    await expect.element(large).toHaveAttribute("src", `${PIXEL}#shot-1`);

    await screen.rerender(testingTab(pictures, [first, ...later]));
    expect(
      screen.container.querySelector('[aria-pressed="true"]')?.getAttribute("data-smoke-step"),
    ).toBe(String(step));
    // The large picture closes with its step, and only then.
    const seen = shot === "shot-1" ? large : pictureOf(screen, step);
    await expect.element(seen).toHaveAttribute("src", `${PIXEL}#${shot}`);
  });

  it("folds the run list to a bar that follows the run, and closes the large picture once another step is asked", async () => {
    await using _window = await sized(1440);
    using _fold = { [Symbol.dispose]: () => removeLocalStorageItem("t3code:testing-list-folded") };
    using pictures = chromePictures("shot-1", "shot-2");
    const first = (answer?: string) =>
      asked(1, "smoke-step 3f9a2c1e 1/2 Cart opens", answer, "shot-1");
    await using screen = await render(testingTab(pictures, [first()]), { router: false });
    await screen.getByRole("button", { name: "Hide" }).click();
    const bar = (text: string) => screen.getByRole("button", { name: text });
    await expect.element(bar("Step 1 of 2 · Asking")).toHaveFocus();
    await expect.element(bar("Step 1 of 2 · Asking")).toHaveAttribute("aria-expanded", "false");
    expect(screen.container.querySelector("[data-smoke-step]")).toBeNull();

    await pictureOf(screen, 1).click();
    const dialog = page.getByRole("dialog");
    await expect.element(dialog.getByRole("img")).toHaveAttribute("src", `${PIXEL}#shot-1`);
    const barText = () => runList(screen).textContent;
    await screen.rerender(testingTab(pictures, [first("Pass")]));
    await vi.waitFor(() => expect(barText()).toBe("Step 1 of 2 · Pass"));
    await expect.element(dialog.getByRole("img")).toHaveAttribute("src", `${PIXEL}#shot-1`);

    await screen.rerender(
      testingTab(pictures, [
        first("Pass"),
        asked(3, "smoke-step 3f9a2c1e 2/2 Order is placed", undefined, "shot-2"),
      ]),
    );
    await expect.element(dialog).not.toBeInTheDocument();
    await expect.element(pictureOf(screen, 2)).toHaveAttribute("src", `${PIXEL}#shot-2`);
    expect(barText()).toBe("Step 2 of 2 · Asking");
  });

  it("keeps the shown step while the list folds, and stays folded after another tab", async () => {
    await using _window = await sized(1440);
    using _fold = { [Symbol.dispose]: () => removeLocalStorageItem("t3code:testing-list-folded") };
    using pictures = chromePictures("shot-1", "shot-2");
    await using screen = await render(
      testingTab(pictures, [
        asked(1, "smoke-step 3f9a2c1e 1/2 Cart opens", "Too slow", "shot-1"),
        asked(3, "smoke-step 3f9a2c1e 2/2 Order is placed", undefined, "shot-2"),
      ]),
      { router: false },
    );
    const hide = screen.getByRole("button", { name: "Hide" });
    await expect.element(hide).toHaveAttribute("aria-expanded", "true");
    await stepRow(screen, "Cart opens").click();
    await hide.click();
    await expect.element(pictureOf(screen, 1)).toBeVisible();
    await screen.getByRole("button", { name: "Step 1 of 2 · Feedback" }).click();
    await expect.element(hide).toHaveFocus();
    await expect.element(stepRow(screen, "Cart opens")).toHaveAttribute("aria-pressed", "true");

    await hide.click();
    await screen.getByRole("tab", { name: "Interview" }).click();
    await screen.getByRole("tab", { name: "Testing" }).click();
    await expect
      .element(screen.getByRole("button", { name: "Step 2 of 2 · Asking" }))
      .toBeVisible();
    await expect.element(hide).not.toBeInTheDocument();
  });

  it("starts the run list folded where it has no room, and leaves the remembered choice alone", async () => {
    await using _window = await sized(700);
    using pictures = chromePictures("shot-1");
    await using screen = await render(
      testingTab(pictures, [asked(1, "smoke-step 3f9a2c1e 1/1 Cart opens", undefined, "shot-1")]),
      { router: false },
    );
    const bar = screen.getByRole("button", { name: "Step 1 of 1 · Asking" });
    const hide = screen.getByRole("button", { name: "Hide" });
    await bar.click();
    await expect.element(stepRow(screen, "Cart opens")).toBeVisible();
    await hide.click();
    await expect.element(bar).toBeVisible();
    await page.viewport(1440, 900);
    await expect.element(hide).toBeVisible();
    // Left open in the narrow tab, it still starts folded the next time.
    await page.viewport(700, 900);
    await bar.click();
    await page.viewport(1440, 900);
    // The list is open in both, so only its place tells that the tab is wide again.
    await vi.waitFor(() =>
      expect(getComputedStyle(runList(screen).parentElement!).flexDirection).toBe("row"),
    );
    await page.viewport(700, 900);
    await expect.element(bar).toBeVisible();
  });

  it("opens a step's picture large, and says when it can't be loaded", async () => {
    await using _window = await sized(1440);
    using pictures = chromePictures("shot-1");
    await using screen = await render(
      testingTab(pictures, [
        asked(1, "smoke-step 3f9a2c1e 1/2 Cart opens", "Pass", "shot-1"),
        asked(3, "smoke-step 3f9a2c1e 2/2 Order is placed", undefined, "gone"),
      ]),
      { router: false },
    );
    await expect.element(screen.getByText("The picture can't be loaded.")).toBeVisible();

    await stepRow(screen, "Cart opens").click();
    await pictureOf(screen, 1).click();
    const large = page.getByRole("dialog").getByRole("img");
    await expect.element(large).toHaveAttribute("src", `${PIXEL}#shot-1`);
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  });

  it("fills the tab with the picture in its own shape, and the run list stays over it while it scrolls", async () => {
    await using _window = await sized(1440);
    const desktop = { item: "page", width: 1512, height: 860 };
    const phone = { item: "phone", width: 600, height: 1400 };
    using pictures = chromePictures(desktop, phone);
    await using screen = await render(
      testingTab(pictures, [
        asked(1, "smoke-step 3f9a2c1e 1/2 Cart opens", "Pass", "page"),
        asked(3, "smoke-step 3f9a2c1e 2/2 Phone fits", undefined, "phone"),
      ]),
      { router: false },
    );
    const region = screen.getByRole("region", { name: /last picture before the question/ });
    const tab = screen.container.querySelector("[data-harness-session-tab] > :last-child")!;
    const fills = async (n: number, shape: { width: number; height: number }) => {
      await expect.element(pictureOf(screen, n)).toBeVisible();
      const room = region.element();
      const drawn = box(pictureOf(screen, n).element());
      expect(box(room)).toEqual(box(tab));
      expect(drawn.left).toBeCloseTo(box(tab).left, 0);
      expect(drawn.top).toBeCloseTo(box(tab).top, 0);
      expect(drawn.width).toBeCloseTo(room.clientWidth, 0);
      expect(drawn.height).toBeCloseTo((drawn.width * shape.height) / shape.width, 0);
    };
    await fills(2, phone);
    await stepRow(screen, "Cart opens").click();
    await fills(1, desktop);
    await stepRow(screen, "Phone fits").click();
    await fills(2, phone);
    await page.viewport(700, 900);
    await expect
      .element(screen.getByRole("button", { name: "Step 2 of 2 · Asking" }))
      .toBeVisible();
    await fills(2, phone);

    await page.viewport(1440, 900);
    await expect.element(screen.getByRole("button", { name: "Hide" })).toBeVisible();
    const before = { list: box(runList(screen)), picture: box(pictureOf(screen, 2).element()) };
    region.element().scrollTop = 500;
    expect(box(pictureOf(screen, 2).element()).top).toBeCloseTo(before.picture.top - 500, 0);
    expect(box(runList(screen))).toEqual(before.list);
    // The next page starts at its top.
    await stepRow(screen, "Cart opens").click();
    await fills(1, desktop);
  });

  it("keeps the row of the step shown in sight in a long run", async () => {
    await using _window = await sized(1440);
    using pictures = chromePictures();
    const rows = [
      ...passedSteps(59),
      asked(59, "smoke-step 3f9a2c1e 60/60 Mail arrives", undefined),
    ];
    await using screen = await render(testingTab(pictures, rows), { router: false });
    const lastInSight = () => {
      const row = box(screen.container.querySelector('[data-smoke-step="60"]')!);
      const list = box(runList(screen));
      return row.top >= list.top && row.bottom <= list.bottom;
    };
    await expect.element(stepRow(screen, "Mail arrives")).toBeVisible();
    expect(lastInSight()).toBe(true);
    screen.container.querySelector<HTMLElement>('[data-smoke-step="1"]')!.click();
    await vi.waitFor(() => expect(lastInSight()).toBe(false));
    await screen.rerender(
      testingTab(pictures, [
        ...rows.slice(0, 59),
        asked(61, "smoke-step 3f9a2c1e 60/60 Mail arrives", undefined),
      ]),
    );
    await vi.waitFor(() => expect(lastInSight()).toBe(true));
  });

  it("never draws a text about the picture under the run list, however long the run is", async () => {
    await using _window = await sized(1440);
    const broken = { item: "broken", width: 600, height: 1400, unreadable: true } as const;
    using pictures = chromePictures(broken);
    await using screen = await render(
      testingTab(pictures, [
        ...passedSteps(58),
        asked(58, "smoke-step 3f9a2c1e 59/60 Order is placed", "Pass", "broken"),
        asked(59, "smoke-step 3f9a2c1e 60/60 Mail arrives", undefined),
      ]),
      { router: false },
    );
    const none = screen.getByText("No picture");
    const unreadable = screen.getByText(/^Image unavailable/);
    const hide = screen.getByRole("button", { name: "Hide" });
    const tab = screen.container.querySelector("[data-harness-session-tab] > :last-child")!;
    const free = async (text: typeof none) => {
      await expect.element(text).toBeVisible();
      const [words, list, room] = [box(text.element()), box(runList(screen)), box(tab)];
      expect(words.left >= list.right || words.top >= list.bottom).toBe(true);
      expect(words.left).toBeGreaterThanOrEqual(room.left);
      expect(words.right).toBeLessThanOrEqual(room.right);
      expect(words.bottom).toBeLessThanOrEqual(room.bottom);
      expect(list.bottom).toBeLessThanOrEqual(room.bottom);
    };
    for (const [width, height] of [
      [1440, 900],
      [760, 500],
      [700, 500],
      [340, 400],
    ] as const) {
      await page.viewport(width, height);
      if (width <= 700) {
        await free(none);
        await screen.getByRole("button", { name: "Step 60 of 60 · Asking" }).click();
      }
      await expect.element(hide).toBeVisible();
      await free(none);
      await stepRow(screen, "Order is placed").click();
      await free(unreadable);
      await stepRow(screen, "Mail arrives").click();
      if (width <= 700) await hide.click();
    }
  });

  it("shows an older run's step only on a click, until the newest run asks again", async () => {
    await using _window = await sized(1440);
    using pictures = chromePictures("old-shot", "new-shot", "next-shot");
    const rows = [
      asked(1, "smoke-step aaaaaaaa 1/1 Logo shows", "Logo is old", "old-shot"),
      asked(3, "smoke-step bbbbbbbb 1/2 Logo is new", "Pass", "new-shot"),
    ];
    await using screen = await render(testingTab(pictures, rows, true), { router: false });
    const image = screen.getByAltText("Step 1: the page as Claude saw it", { exact: true });
    await expect.element(image).toHaveAttribute("src", `${PIXEL}#new-shot`);
    await expect.element(stepRow(screen, "Logo shows")).not.toBeInTheDocument();
    const missing = screen.getByText("Older runs aren't listed.");
    await expect.element(missing).not.toBeInTheDocument();
    await screen.getByRole("button", { name: "Older runs (1)" }).click();
    await expect.element(stepRow(screen, "Logo shows")).toBeVisible();
    await expect.element(missing).toBeVisible();
    expect(pictures.asked()).toEqual(["new-shot"]);

    const pressed = () =>
      [...screen.container.querySelectorAll('[aria-pressed="true"]')].map((row) => row.textContent);
    await stepRow(screen, "Logo shows").click();
    await expect.element(image).toHaveAttribute("src", `${PIXEL}#old-shot`);
    expect(pictures.asked()).toEqual(["new-shot", "old-shot"]);
    expect(pressed()).toEqual([expect.stringContaining("Logo shows")]);

    await screen.rerender(
      testingTab(pictures, [
        ...rows,
        asked(5, "smoke-step bbbbbbbb 2/2 Menu opens", undefined, "next-shot"),
      ]),
    );
    await expect.element(pictureOf(screen, 2)).toHaveAttribute("src", `${PIXEL}#next-shot`);
    expect(pressed()).toEqual([expect.stringContaining("Menu opens")]);
  });

  it("says when older runs are left out, once a run shows", async () => {
    const older = "Older runs aren't listed.";
    const cut = asked(1, "smoke-step aaaaaaaa 2/2 Logo shows", "Pass");
    const whole = asked(3, "smoke-step bbbbbbbb 1/1 Logo is new", "Pass");
    const tab = (rows: ReadonlyArray<HarnessAskedQuestions>, truncated: boolean) =>
      frame({ startTab: "testing", questions: questionsOf(rows, truncated) });
    await using screen = await render(tab([cut, whole], true), { router: false });
    await expect.element(screen.getByText("Run bbbbbbbb")).toBeVisible();
    await expect.element(screen.getByText(older)).toBeVisible();
    expect(screen.container.textContent).not.toContain("Run aaaaaaaa");

    await screen.rerender(tab([cut, whole], false));
    await expect.element(screen.getByText("Run aaaaaaaa")).toBeVisible();
    expect(screen.container.textContent).not.toContain(older);

    // With no run to show, the tab already says that the list is cut off.
    await screen.rerender(tab([cut], true));
    await expect.element(screen.getByText("No testing run yet")).toBeVisible();
    expect(screen.container.textContent).not.toContain(older);
  });

  it("never says a session has no questions while they load or fail to load", async () => {
    const loading: SessionQuestions = { list: null, error: null };
    for (const startTab of ["testing", "interview"] as const) {
      await using screen = await render(frame({ startTab, questions: loading }), { router: false });
      await expect.element(screen.getByText("Loading the questions…")).toBeVisible();
      await screen.rerender(
        frame({ startTab, questions: { ...loading, error: "The server is away" } }),
      );
      await expect.element(screen.getByRole("alert")).toHaveTextContent("The server is away");
      expect(screen.container.textContent).not.toContain("yet");
      expect(screen.container.textContent).not.toContain("Loading the questions…");
    }
  });

  it("Interview lists every question oldest first with the owner's own answer", async () => {
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    await using _viewport = {
      [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
    };
    await page.viewport(1280, 800);
    const partly: HarnessAskedQuestions = {
      ...asked(7, "Which colour?", "Blue"),
      questions: [
        { id: "q", header: "Colour", question: "Which colour?", options: ["Blue", "Red"] },
        { id: "size", header: "Size", question: "Which size?", options: [] },
      ],
    };
    await using screen = await render(
      frame({
        startTab: "interview",
        questions: questionsOf(
          [
            asked(1, "Start coding?", "Yes, start coding"),
            asked(3, "Use the old table?", null),
            asked(5, "Any notes?", ""),
            partly,
            asked(9, "Which day?", undefined),
          ],
          true,
        ),
      }),
      { router: false },
    );
    await expect.element(screen.getByText("Start coding?")).toBeVisible();
    const rows = [...screen.container.querySelectorAll("[data-harness-question]")].map((row) => [
      row.querySelector("[data-question-text]")?.textContent,
      row.querySelector("[data-answer]")?.getAttribute("data-answer"),
      row.querySelector("[data-answer]")?.textContent,
    ]);
    expect(rows).toEqual([
      ["Start coding?", "given", "Yes, start coding"],
      ["Use the old table?", "none", "Not answered"],
      ["Any notes?", "empty", "Left empty"],
      ["Which colour?", "given", "Blue"],
      ["Which size?", "none", "Not answered"],
    ]);
    // Open, it is its card under the list and nothing more.
    expect(screen.getByText("Which day?").query()).toBeNull();
    await expect.element(screen.getByText("Older questions aren't listed.")).toBeVisible();
    const first = screen.container.querySelector("[data-harness-question] time");
    expect(first?.getAttribute("datetime")).toBe(new Date(2026, 11, 22, 10, 1).toISOString());
  });

  it("Interview says when a session asked nothing", async () => {
    await using screen = await render(frame({ startTab: "interview" }), { router: false });
    await expect.element(screen.getByText("No questions yet")).toBeVisible();
  });

  it("opens on the tab a link asked for once, and on Chat otherwise", async () => {
    const selected = () =>
      screen.container.querySelector('[role="tab"][aria-selected="true"]')?.textContent;
    await using screen = await render(frame({ startTab: "testing" }), { router: false });
    expect(selected()).toBe("Testing");
    await screen.getByRole("tab", { name: "Chat" }).click();
    expect(selected()).toBe("Chat");
    // Settings covers the session and drops the link's search; coming back restores it.
    await screen.rerender(frame());
    await screen.rerender(frame({ startTab: "testing" }));
    expect(selected()).toBe("Chat");
    await screen.rerender(frame({ startTab: "interview" }));
    expect(selected()).toBe("Interview");
  });

  it("answers a question by digit only while its answer box is shown", async () => {
    const onToggleOption = vi.fn(() => true);
    const onAdvance = vi.fn();
    const chat = (
      <ComposerPendingUserInputPanel
        pendingUserInputs={[
          {
            requestId: RuntimeRequestId.make("step-1"),
            createdAt: "2026-12-22T00:00:00.000Z",
            dismissible: false,
            responseCapability: "live",
            questions: [
              {
                id: "step",
                header: "Testing",
                question: "smoke-step 3f9a2c1e 1/1 Cart opens",
                options: [
                  { label: "Pass", description: "It works" },
                  { label: "Feedback", description: "It does not" },
                ],
                multiSelect: false,
              },
            ],
          },
        ]}
        cwd={undefined}
        threadRef={scopeThreadRef(session.environmentId, ThreadId.make("thread-1"))}
        respondingRequestIds={[]}
        answers={{}}
        questionIndex={0}
        onToggleOption={onToggleOption}
        onAdvance={onAdvance}
        onDismiss={vi.fn()}
      />
    );
    const answerBox = () =>
      screen.container.querySelector<HTMLElement>("[data-pending-user-input-toggle]")!;
    const press = async (name: string, open: boolean) => {
      onToggleOption.mockClear();
      onAdvance.mockClear();
      await screen.rerender(frame({ chat, answerBox: open }));
      await screen.getByRole("tab", { name }).click();
      await userEvent.keyboard("1");
    };
    await using screen = await render(frame({ chat }));
    for (const [name, open] of [
      ["Testing", true],
      ["Testing", false],
      ["Interview", false],
    ] as const) {
      await press(name, open);
      expect(onToggleOption, `${name} ${open}`).not.toHaveBeenCalled();
      expect(answerBox().checkVisibility()).toBe(false);
    }
    for (const name of ["Interview", "Chat"]) {
      await press(name, true);
      expect(onToggleOption.mock.calls, name).toEqual([["step", "Pass"]]);
      expect(answerBox().checkVisibility()).toBe(true);
      await vi.waitFor(() => expect(onAdvance).toHaveBeenCalledOnce());
    }
  });

  it("sends no dictation and takes no paste while Chat is hidden", async () => {
    const submit = vi.fn();
    const paste = vi.fn(() => true);
    function Listeners() {
      const composer = useRef<ChatComposerHandle | null>({
        isModelPickerOpen: () => false,
        pasteTextAtEnd: paste,
      } as never);
      useDictationSubmissionShortcut({ enabled: true, onKeyDown: submit });
      usePasteToFocusComposer(ThreadId.make("thread-1"), composer);
      return null;
    }
    const act = () => {
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/plain", "hello");
      document.body.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
      );
    };
    await using screen = await render(frame({ chat: <Listeners /> }), { router: false });
    await screen.getByRole("tab", { name: "Testing" }).click();
    act();
    expect([submit.mock.calls.length, paste.mock.calls.length]).toEqual([0, 0]);
    await screen.getByRole("tab", { name: "Chat" }).click();
    act();
    expect([submit.mock.calls.length, paste.mock.calls.length]).toEqual([1, 1]);
  });

  it("keeps an outer background or hidden thread as it is", async () => {
    function State() {
      const background = use(BackgroundThreadContext);
      const hidden = use(HiddenThreadContext);
      return <p data-state="">{`${background} ${hidden}`}</p>;
    }
    const state = () => screen.container.querySelector("[data-state]")?.textContent;
    await using screen = await render(
      <BackgroundThreadContext value>{frame({ chat: <State /> })}</BackgroundThreadContext>,
      { router: false },
    );
    expect(state()).toBe("true false");
    await screen.getByRole("tab", { name: "Testing" }).click();
    expect(state()).toBe("true true");
    await screen.getByRole("tab", { name: "Interview" }).click();
    expect(state()).toBe("true true");
  });

  it("counts the ticket's stage and test only for the pull request it shows", async () => {
    const gates = async (
      stage: number,
      state: "open" | "merged",
      testState?: HarnessTestState | null,
      commandsLeft = false,
    ) => {
      await using screen = await render(
        frame({
          session: { ...withPr, pullRequest: { ...withPr.pullRequest!, state } },
          ticket: atStage(stage),
          test: { state: testState, commandsLeft },
        }),
        { router: false },
      );
      const list = screen.getByRole("list", { name: "Shipping gates" }).element();
      // The gates have the stage; the header does not say it again.
      expect(screen.container.querySelector("[data-harness-delivery-strip]")).toBeNull();
      return [...list.querySelectorAll('[data-done="true"]')].map((gate) =>
        gate.textContent!.replace(/^✓ /u, ""),
      );
    };
    const PR = "PR #42";
    expect(await gates(12, "merged")).toEqual([
      "Testing confirmed",
      PR,
      "Merged",
      "Deployed",
      "Verified live",
    ]);
    // The ticket's second pull request: the stage still speaks of the first one.
    expect(await gates(12, "open")).toEqual(["Testing confirmed", PR]);
    expect(await gates(12, "open", "testing")).toEqual([PR]);
    expect(await gates(8, "open", "accepted")).toEqual(["Testing confirmed", PR]);
    expect(await gates(11, "merged", "liveBad")).toEqual([
      "Testing confirmed",
      PR,
      "Merged",
      "Deployed",
    ]);
    expect(await gates(9, "open", "notRight")).toEqual([PR]);
    // Its commands have not all run: merged is not live.
    expect(await gates(12, "merged", "liveOwed", true)).toEqual([
      "Testing confirmed",
      PR,
      "Merged",
    ]);
  });

  it("the header calls nothing live before all of it is, and leaves it to the chat's own words", async () => {
    const at = (state: "open" | "merged", commandsLeft: boolean, more: object = {}) =>
      frame({
        startTab: "testing",
        session: { ...withPr, pullRequest: { ...withPr.pullRequest!, state } },
        ticket: atStage(12),
        test: { state: "liveOwed", commandsLeft },
        ...more,
      });
    await using screen = await render(at("open", false), { router: false });
    const now = () =>
      screen.container.querySelector("[data-harness-delivery-strip] [data-current]")?.textContent;
    expect(now()).toBe("Testing");
    await screen.rerender(at("merged", true));
    expect(now()).toBe("Testing");
    await screen.rerender(at("merged", false));
    expect(now()).toBe("Verified live");
  });

  it("says that a merge waits for the checks, and calls nothing a failure", async () => {
    using toast = vi.spyOn(toastManager, "add");
    const message = "Its checks still run. Merge it once they are green.";
    const readHead = vi
      .fn<ThreadMerge["readHead"]>()
      .mockResolvedValueOnce({ ok: false, message, waits: true })
      .mockResolvedValue(headAt("3f9a1c0e77"));
    const merge = async () => ({ ok: false, message, waits: true }) as const;
    const offered = {
      ticket: { code: "ABC-042", title: "Filter by colour" },
      pullRequest: withPr.pullRequest!,
      readHead,
      merge,
    };
    await using screen = await render(
      frame({ session: withPr, ticket: atStage(8), merge: offered }),
      { router: false },
    );
    const open = screen.getByRole("button", { name: "Merge" });
    await open.click();
    const dialog = page.getByRole("alertdialog");
    expect(dialog.element().textContent).toContain("ABC-042 · Filter by colour");
    await expect.element(dialog.getByText(message)).toBeVisible();
    expect(dialog.getByText(message).element().className).not.toContain("destructive");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect.element(dialog).not.toBeInTheDocument();
    await open.click();
    await dialog.getByRole("button", { name: "Merge" }).click();
    await vi.waitFor(() =>
      expect(toast).toHaveBeenCalledWith({
        type: "info",
        title: "PR #42 waits for its checks",
        description: message,
      }),
    );
  });

  it("merges once, after asking, and only where the chat's question holds the next step", async () => {
    using toast = vi.spyOn(toastManager, "add");
    let answer = (_: MergeOutcome) => {};
    const merge = vi.fn(
      (_shown: Parameters<ThreadMerge["merge"]>[0]) =>
        new Promise<MergeOutcome>((resolve) => (answer = resolve)),
    );
    const heads: Array<(head: HeadOutcome) => void> = [];
    const readHead = vi.fn(
      (_number: number) => new Promise<HeadOutcome>((resolve) => void heads.push(resolve)),
    );
    const offered = {
      ticket: { code: "ABC-042", title: "Filter by colour" },
      pullRequest: withPr.pullRequest!,
      readHead,
      merge,
    };
    {
      await using screen = await render(frame({ session: withPr, ticket: atStage(8) }), {
        router: false,
      });
      await expect.element(screen.getByRole("list", { name: "Shipping gates" })).toBeVisible();
      expect(screen.container.querySelector("[data-harness-shipping-bar] button")).toBeNull();
    }
    await using screen = await render(
      frame({ session: withPr, ticket: atStage(8), merge: offered }),
      { router: false },
    );
    const open = screen.getByRole("button", { name: "Merge" });
    await open.click();
    const dialog = page.getByRole("alertdialog");
    await expect.element(dialog.getByRole("heading", { name: "Merge PR #42?" })).toBeVisible();
    await expect
      .element(dialog.getByText("Merging also approves the pull request", { exact: false }))
      .toBeVisible();
    // Nothing to approve before the commit is known, and no answer meant for an earlier dialog.
    const mergeNow = dialog.getByRole("button", { name: "Merge" });
    await expect.element(mergeNow).toBeDisabled();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect.element(dialog).not.toBeInTheDocument();
    await open.click();
    heads[1]!({ ok: false, message: "github.com did not answer in time." });
    await expect.element(dialog.getByText("github.com did not answer in time.")).toBeVisible();
    await act(async () => heads[0]!(headAt("0ld0ld0ld0")));
    await expect.element(mergeNow).toBeDisabled();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect.element(dialog).not.toBeInTheDocument();
    await open.click();
    // Its host has another base branch now than the chat's list: only what was just read counts.
    expect(dialog.element().textContent).not.toContain(withPr.pullRequest!.baseBranch);
    heads[2]!(headAt("3f9a1c0e77", "production"));
    await expect.element(dialog.getByText("example/shop", { exact: true })).toBeVisible();
    // Nor does the older list say which branch goes in.
    expect(dialog.element().textContent).not.toContain(withPr.pullRequest!.headBranch);
    await expect.element(dialog.getByText("production", { exact: true })).toBeVisible();
    await expect.element(dialog.getByText("3f9a1c0e", { exact: true })).toBeVisible();
    // The agent links another pull request: the dialog stays with what the owner reads.
    await screen.rerender(
      frame({
        session: withPr,
        ticket: atStage(8),
        merge: { ...offered, pullRequest: { ...withPr.pullRequest!, number: 43 } },
      }),
    );
    await expect.element(dialog.getByRole("heading", { name: "Merge PR #42?" })).toBeVisible();
    expect(merge).not.toHaveBeenCalled();
    await mergeNow.dblClick();
    expect(merge.mock.calls).toEqual([
      [
        {
          number: 42,
          host: "github.com",
          repository: "example/shop",
          baseBranch: "production",
          headSha: "3f9a1c0e77",
        },
      ],
    ]);

    // The server refuses: the reason shows, and the button is there to try again.
    answer({ ok: false, message: "PR #42 is closed, not open." });
    await vi.waitFor(() =>
      expect(toast).toHaveBeenCalledWith(
        expect.objectContaining({ type: "error", description: "PR #42 is closed, not open." }),
      ),
    );
    await expect.element(open).toBeEnabled();
    await open.click();
    await expect.element(dialog.getByRole("heading", { name: "Merge PR #43?" })).toBeVisible();
    heads[3]!({ ...headAt("5a5a5a5a", "ma\u202Ein"), host: "git.example.test" });
    await expect.element(dialog.getByText("git.example.test/example/shop")).toBeVisible();
    await expect.element(dialog.getByText("U+202E")).toBeVisible();
    await mergeNow.click();
    answer({ ok: true, told: false });
    await expect.element(screen.getByRole("button", { name: "Merged" })).toBeDisabled();
    expect(merge).toHaveBeenCalledTimes(2);
    expect(toast).toHaveBeenLastCalledWith(
      expect.objectContaining({
        type: "warning",
        title: "PR #43 is merged, but its chat does not know",
      }),
    );
  });

  it.each([
    ["the folder's current branch", null, null, "chore/JKLM-597-version-check"],
    ["its own worktree's recorded branch", "/wt/jklm-596", null, "chore/JKLM-596-harness-hello"],
    ["its open pull request's branch", null, "open", "chore/JKLM-596-cart"],
    ["the folder's branch once that is merged", null, "merged", "chore/JKLM-597-version-check"],
  ])("shows %s", async (_name, worktreePath, state, expected) => {
    const environmentId = EnvironmentId.make("env-1");
    const projectId = ProjectId.make("project-1");
    const threadRef = scopeThreadRef(environmentId, ThreadId.make("thread-1"));
    const liveStatus = chatGitStatusAtom(
      vcsEnvironment.status({ environmentId, input: { cwd: "/code/invoyer" } }),
    );
    using registry = Object.assign(
      AtomRegistry.make({
        initialValues: [
          Atom.initialValue(environmentThreadShells.quietThreadShellAtom(threadRef), {
            title: "JKLM-596 Harness hello",
            branch: "chore/JKLM-596-harness-hello",
            source: { creationSource: "web" },
            pullRequests:
              state === null
                ? []
                : [
                    {
                      number: 1,
                      source: "created",
                      snapshot: { state, headBranch: "chore/JKLM-596-cart", baseBranch: "main" },
                    },
                    // Another chat's, there because GitHub stacks the two.
                    { number: 2, source: "stack", snapshot: { state: "open", headBranch: "x" } },
                  ].toSorted((a, b) =>
                    state === "open" ? a.number - b.number : b.number - a.number,
                  ),
            lineage: {
              rootThreadId: threadRef.threadId,
              parentThreadId: null,
              relationshipToParent: null,
            },
          } as never),
          Atom.initialValue(environmentThreadShells.threadWorkspaceAtom(threadRef), {
            projectId,
            worktreePath,
          }),
          Atom.initialValue(
            environmentProjects.projectAtom(scopeProjectRef(environmentId, projectId)),
            { workspaceRoot: "/code/invoyer" } as never,
          ),
          Atom.initialValue(liveStatus, {
            isRepo: true,
            refName: "chore/JKLM-597-version-check",
            headSha: undefined,
            hasWorkingTreeChanges: false,
            pr: null,
          }),
        ],
      }),
      {
        [Symbol.dispose]() {
          registry.dispose();
        },
      },
    );
    function Branch() {
      const session = useHarnessSession(threadRef);
      return (
        <p data-branch="" data-pull-request={session?.pullRequest?.number ?? "none"}>
          {session?.branch}
        </p>
      );
    }
    await using screen = await render(
      <RegistryContext value={registry}>
        <Branch />
      </RegistryContext>,
      { router: false },
    );
    const shown = screen.container.querySelector<HTMLElement>("[data-branch]")!;
    expect(shown.textContent).toBe(expected);
    expect(shown.dataset.pullRequest).toBe(state === null ? "none" : "1");
  });
});
