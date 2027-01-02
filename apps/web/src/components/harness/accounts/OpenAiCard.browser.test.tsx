import { RegistryContext } from "@effect/atom-react";
import type { HarnessOpenAiAccount } from "@t3tools/contracts/harnessAccounts";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ProviderAuthState } from "@t3tools/contracts/providerSetup";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";

import { knownComputers, MAC_B } from "../../../../test/computers";
import { render } from "../../../../test/render";
import { pickedComputerAtom } from "../computers";
import { AccountsPage } from "./AccountsPage";
import {
  HarnessAccountsClientContext,
  type HarnessAccountsClient,
  type HarnessOpenAiSignIn,
} from "./harnessAccountsClient";

const LATER = 4_000_000_000;
const SIGNED_IN: HarnessOpenAiAccount = {
  state: "signedIn",
  email: "owner@example.com",
  plan: "Plus",
  windows: [
    { kind: "session", utilization: 0.37, resetsAt: LATER },
    { kind: "weekly", utilization: 0.12, resetsAt: LATER },
  ],
};
const nobody = (state: HarnessOpenAiAccount["state"]): HarnessOpenAiAccount => ({
  state,
  email: null,
  plan: null,
  windows: null,
});
const LINK = "https://auth.openai.com/oauth/authorize?state=made-up";

/** Stands in for the server: `account` is what is true there, asked for again on a refresh. */
function codexServer(initial: HarnessOpenAiAccount) {
  let account = initial;
  let auth: ProviderAuthState = {
    instanceId: ProviderInstanceId.make("openai-security"),
    phase: "idle",
    flowId: null,
    authorizationUrl: null,
    expiresAt: null,
    message: null,
    interaction: null,
  };
  const viewers = new Set<(state: ProviderAuthState) => void>();
  const tell = (patch: Partial<ProviderAuthState>) => {
    auth = { ...auth, ...patch };
    for (const viewer of viewers) viewer(auth);
  };
  const signIn = {
    start: vi.fn<HarnessOpenAiSignIn["start"]>(async () =>
      tell({ phase: "starting", flowId: "flow-1", message: null }),
    ),
    cancel: vi.fn<HarnessOpenAiSignIn["cancel"]>(async () =>
      tell({ phase: "cancelled", interaction: null }),
    ),
    watch: (onState) => {
      viewers.add(onState);
      onState(auth);
      return () => viewers.delete(onState);
    },
    signOut: vi.fn<HarnessOpenAiSignIn["signOut"]>(async () => {
      account = nobody("signedOut");
    }),
  } satisfies HarnessOpenAiSignIn;
  return {
    signIn,
    tell,
    viewers,
    answer: Atom.make((): AsyncResult.AsyncResult<HarnessOpenAiAccount, unknown> =>
      AsyncResult.success(account),
    ),
    finish: (as: HarnessOpenAiAccount) => {
      account = as;
      tell({ phase: "succeeded", interaction: null });
    },
  };
}

function Page(props: {
  readonly account: Atom.Atom<AsyncResult.AsyncResult<HarnessOpenAiAccount, unknown>>;
  readonly signIn?: HarnessOpenAiSignIn | null;
}) {
  const client: HarnessAccountsClient = {
    accounts: {
      kind: "ready",
      value: {
        accounts: [
          {
            id: "main",
            label: "Main",
            kind: "signedIn",
            reservedFor: null,
            identity: null,
            meter: { fiveHour: null, sevenDay: null, status: "usable", updatedAt: null },
          },
        ],
        switchAt: 0.98,
        rolloverAt: 0.8,
      },
    },
    measure: async () => undefined,
    add: null,
    remove: null,
    setIdentity: null,
    markSignedIn: null,
    logins: null,
    openAi: { account: props.account, signIn: props.signIn ?? null },
  };
  return (
    <HarnessAccountsClientContext value={client}>
      <AccountsPage />
    </HarnessAccountsClientContext>
  );
}

const answered = (account: HarnessOpenAiAccount) => Atom.make(AsyncResult.success(account));
const card = () => document.querySelector('[data-harness-account="openai"]');
const text = () => card()?.textContent ?? "";
const button = (name: string) => page.getByRole("button", { name, exact: true });
const inDialog = (name: string) =>
  page.getByRole("dialog").getByRole("button", { name, exact: true });

describe("the OpenAI card", () => {
  it("tells who, the plan, what runs on it and how much is used", async () => {
    await using _screen = await render(<Page account={answered(SIGNED_IN)} />);
    for (const shown of [
      "OpenAI",
      "Signed in as owner@example.com · Plus",
      "Security reviews only",
      "5 h window37%",
      "This week12%",
    ]) {
      expect(text()).toContain(shown);
    }
    expect(text()).toMatch(/Signed in(?! as)/);
    // The rules under the accounts don't know it.
    expect(document.body.textContent?.split("OpenAI")).toHaveLength(2);
  });

  it.each([
    [
      "no room",
      { ...SIGNED_IN, windows: [{ kind: "weekly", utilization: 1, resetsAt: LATER }] },
      [
        /No room until (Mon|Tue|Wed|Thu|Fri|Sat|Sun)/,
        "Claude does the security reviews.",
        "This week100%",
      ],
    ],
    [
      "no room, no time known",
      { ...SIGNED_IN, windows: [{ kind: "monthly", utilization: 1, resetsAt: null }] },
      ["No room", "This month100%", "Claude does the security reviews."],
    ],
    [
      "near its limit",
      { ...SIGNED_IN, windows: [{ kind: "session", utilization: 0.93, resetsAt: LATER }] },
      ["Near limit"],
    ],
    ["limits not told", { ...SIGNED_IN, windows: null }, ["Codex did not tell its limits."]],
    ["no address told", { ...SIGNED_IN, email: null }, ["Signed in with ChatGPT · Plus"]],
    ["signed out", nobody("signedOut"), ["Signed out", "Claude does the security reviews."]],
    ["an API key", nobody("otherSignIn"), ["Not ChatGPT", "Each review costs extra."]],
    [
      "no Codex",
      nobody("notInstalled"),
      ["Codex not installed", "Claude does the security reviews."],
    ],
  ] as const)("says how it stands: %s", async (_, account, shown) => {
    await using _screen = await render(<Page account={answered(account)} />);
    for (const part of shown) expect(text()).toMatch(part);
  });

  it("is not there on a computer whose Resolver does not know it, and says so when Codex is silent", async () => {
    const failed = (cause: Cause.Cause<unknown>) =>
      Atom.make(AsyncResult.failure<HarnessOpenAiAccount, unknown>(cause));
    await using old = await render(
      <Page account={failed(Cause.die("Unknown request tag: harnessAccounts.openAi"))} />,
    );
    expect(document.querySelectorAll("[data-harness-account]")).toHaveLength(1);
    await old.rerender(
      <Page account={failed(Cause.fail(new Error("Codex did not answer. Try again.")))} />,
    );
    expect(text()).toContain("Codex did not answer. Try again.");
    await old.rerender(<Page account={Atom.make(AsyncResult.initial(true))} />);
    expect(text()).toContain("Asking Codex…");
  });

  it("signs in on OpenAI's page and then shows who it is", async () => {
    const opened = vi.spyOn(window, "open").mockReturnValue(null);
    const server = codexServer(nobody("signedOut"));
    await using _screen = await render(<Page account={server.answer} signIn={server.signIn} />);
    await userEvent.click(button("Sign in"));
    await userEvent.dblClick(inDialog("Sign in"));
    expect(server.signIn.start).toHaveBeenCalledOnce();
    // The second click of a slower double click lands on the button that took its place.
    inDialog("Cancel sign-in")
      .element()
      .dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 2 }));
    expect(server.signIn.cancel).not.toHaveBeenCalled();
    server.tell({
      phase: "waiting",
      interaction: {
        type: "browser",
        id: "browser",
        url: LINK,
        requiresConsent: false,
        acceptsCallback: false,
      },
    });
    await userEvent.click(inDialog("Open OpenAI's page"));
    expect(opened).toHaveBeenCalledOnce();
    // The browser blocked it, so the link is there to copy.
    await expect.element(page.getByRole("alert")).toHaveTextContent("Unable to open link.");
    await expect.element(page.getByRole("textbox", { name: "Link to copy" })).toHaveValue(LINK);

    server.finish(SIGNED_IN);
    await vi.waitFor(() => expect(text()).toContain("Signed in as owner@example.com · Plus"));
    await userEvent.click(inDialog("Done"));
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
    expect(server.viewers.size).toBe(0);
    await expect.element(button("Sign in")).not.toBeInTheDocument();
    opened.mockRestore();
  });

  it.each(["browser", "deviceCode"] as const)(
    "names an address that is not OpenAI's, whole, and does not open it (%s)",
    async (type) => {
      const url = `https://auth.openai.com.${"account.".repeat(20)}example.test/\u202Eoauth`;
      const server = codexServer(nobody("signedOut"));
      server.tell({
        phase: "waiting",
        flowId: "flow-1",
        interaction:
          type === "browser"
            ? { type, id: type, url, requiresConsent: false, acceptsCallback: false }
            : { type, id: type, url, userCode: "ABCD-1234" },
      });
      await using _screen = await render(<Page account={server.answer} signIn={server.signIn} />);
      await userEvent.click(button("Sign in"));
      await expect.element(inDialog("Cancel sign-in")).toBeVisible();
      const shown = document.querySelector('[role="dialog"]')!;
      expect(shown.textContent).toContain(url.replace("\u202E", "U+202E"));
      expect(shown.textContent).not.toMatch(/OpenAI's page|ABCD-1234|Copy link/);
      expect(shown.querySelector("input")).toBeNull();
    },
  );

  it("shows the code for a computer elsewhere, and picks the sign-in up again after closing", async () => {
    const server = codexServer(nobody("signedOut"));
    server.tell({
      phase: "waiting",
      flowId: "flow-1",
      interaction: { type: "deviceCode", id: "deviceCode", url: LINK, userCode: "ABCD-1234" },
    });
    await using _screen = await render(
      <RegistryContext
        value={knownComputers({ a: "connected", b: "connected" }, [[pickedComputerAtom, MAC_B]])}
      >
        <Page account={server.answer} signIn={server.signIn} />
      </RegistryContext>,
    );
    await userEvent.click(button("Sign in"));
    await expect.element(page.getByText("ABCD-1234")).toBeVisible();
    await expect
      .element(page.getByText("Codex keeps the sign-in on Mac B", { exact: false }))
      .toBeVisible();
    await userEvent.keyboard("{Escape}");
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
    expect(server.signIn.cancel).not.toHaveBeenCalled();
    await userEvent.click(button("Sign in"));
    await userEvent.click(inDialog("Cancel sign-in"));
    expect(server.signIn.cancel).toHaveBeenCalledExactlyOnceWith("flow-1");
    await expect.element(page.getByText("Sign-in cancelled.")).toBeVisible();

    // Another device signs in: its link and code are not here.
    server.tell({ phase: "waiting", flowId: null, interaction: null });
    await expect
      .element(page.getByText("being signed in on another device", { exact: false }))
      .toBeVisible();
    server.tell({ phase: "failed", message: "Codex sign-in expired. Try again." });
    await expect.element(page.getByText("Codex sign-in expired. Try again.")).toBeVisible();
    await expect.element(inDialog("Sign in")).toBeEnabled();
  });

  it("signs out only after saying that every program on the computer loses it", async () => {
    const server = codexServer(SIGNED_IN);
    server.tell({ phase: "succeeded", flowId: "flow-before" });
    server.signIn.signOut.mockRejectedValueOnce(new Error("Codex could not sign out. Try again."));
    await using _screen = await render(<Page account={server.answer} signIn={server.signIn} />);
    await userEvent.click(button("Sign out"));
    await expect
      .element(page.getByText("every program there that uses it", { exact: false }))
      .toBeVisible();
    expect(server.signIn.signOut).not.toHaveBeenCalled();
    const confirm = page.getByRole("alertdialog").getByRole("button", { name: "Sign out" });
    await userEvent.click(confirm);
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent("Codex could not sign out. Try again.");
    expect(text()).toContain("Signed in as owner@example.com");
    await userEvent.click(confirm);
    await vi.waitFor(() => expect(text()).toContain("Signed out"));
    expect(server.signIn.signOut).toHaveBeenCalledTimes(2);
    await vi.waitFor(() => expect(document.querySelector('[role="alertdialog"]')).toBeNull());
    // The sign-in that ended before is over.
    await userEvent.click(button("Sign in"));
    await expect.element(inDialog("Sign in")).toBeVisible();
    await expect.element(inDialog("Done")).not.toBeInTheDocument();
  });

  it("offers ChatGPT in place of an API key, and never to remove the key, which nobody may have elsewhere", async () => {
    const server = codexServer(nobody("otherSignIn"));
    await using screen = await render(<Page account={server.answer} signIn={server.signIn} />);
    await userEvent.click(button("Sign in"));
    await expect
      .element(page.getByText("It takes the place of the sign-in Codex has now."))
      .toBeVisible();
    expect(card()!.querySelectorAll("button")).toHaveLength(1);
    await screen.rerender(
      <Page account={answered(nobody("notInstalled"))} signIn={server.signIn} />,
    );
    expect(card()!.querySelectorAll("button")).toHaveLength(0);
  });

  it("a device without the owner's right sees it without a button", async () => {
    await using screen = await render(<Page account={answered(SIGNED_IN)} />);
    expect(card()!.querySelectorAll("button")).toHaveLength(0);
    await screen.rerender(<Page account={answered(nobody("signedOut"))} />);
    expect(card()?.querySelectorAll("button")).toHaveLength(0);
    expect(text()).toContain("Signed out");
  });
});
