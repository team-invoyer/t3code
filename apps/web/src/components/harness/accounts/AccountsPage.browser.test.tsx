import { RegistryContext } from "@effect/atom-react";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ProviderAuthState } from "@t3tools/contracts/providerSetup";
import {
  ALWAYS_RESERVED_TICKET_PREFIXES,
  type HarnessAccountAddInput,
  type HarnessAccountView,
} from "@t3tools/contracts/harnessAccounts";
import { useState, useSyncExternalStore, type ReactNode } from "react";
import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";

import { knownComputers, MAC_B } from "../../../../test/computers";
import { render } from "../../../../test/render";
import { expectTimeFormatFollowed } from "../../../../test/timeFormat";
import { pickedComputerAtom } from "../computers";
import { AccountsPage } from "./AccountsPage";
import {
  HarnessAccountsClientContext,
  type HarnessAccountsClient,
  type HarnessLoginsClient,
} from "./harnessAccountsClient";

const TOKEN = "sk-ant-oat01-SENTINEL-must-not-render";

const MAIN: HarnessAccountView = {
  id: "main",
  label: "Main",
  kind: "signedIn",
  reservedFor: null,
  identity: null,
  meter: {
    fiveHour: { utilization: 0.96, resetsAt: 4_000_000_000 },
    sevenDay: { utilization: 0.54, resetsAt: 4_000_400_000 },
    status: "usable",
    updatedAt: null,
  },
};

/** Stands in for the server: keeps the token on its side, answers with a view without it. */
function FakeServer(props: {
  readonly onAdd: (input: HarnessAccountAddInput) => void;
  readonly children: ReactNode;
}) {
  const [accounts, setAccounts] = useState<ReadonlyArray<HarnessAccountView>>([MAIN]);
  const client: HarnessAccountsClient = {
    accounts: { kind: "ready", value: { accounts, switchAt: 0.98, rolloverAt: 0.8 } },
    measure: async () => undefined,
    add: async (input) => {
      props.onAdd(input);
      const view: HarnessAccountView = {
        id: "acct-1",
        label: input.label,
        kind: "token",
        reservedFor: input.reservedFor,
        identity: input.identity,
        meter: { fiveHour: null, sevenDay: null, status: "usable", updatedAt: null },
      };
      setAccounts((current) => [...current, view]);
      return view;
    },
    remove: async () => undefined,
    setIdentity: async () => undefined,
    markSignedIn: null,
    logins: null,
    openAi: null,
  };
  return (
    <HarnessAccountsClientContext.Provider value={client}>
      {props.children}
    </HarnessAccountsClientContext.Provider>
  );
}

const LINK = "https://claude.ai/oauth/authorize?code=true&state=made-up";

const login = (
  id: string,
  label: string,
  email: string | null,
  more: Partial<HarnessAccountView> = {},
): HarnessAccountView => ({
  id,
  label,
  kind: "signedIn",
  reservedFor: null,
  identity: email === null ? null : { email, organizationId: `org-${id}` },
  signedInAs: email,
  chrome: { state: "unused", at: null },
  meter: {
    fiveHour: null,
    sevenDay: null,
    status: email === null ? "needsSignIn" : "usable",
    updatedAt: null,
  },
  ...more,
});

const MAIN_NOW: HarnessAccountView = {
  ...MAIN,
  identity: { email: "main@example.com", organizationId: "org-main" },
  signedInAs: "main@example.com",
  chrome: { state: "answered", at: Date.parse("2026-12-23T14:20:00") / 1000 },
  meter: { ...MAIN.meter, fiveHour: null },
};

/**
 * Stands in for a server with logins. `accounts` is what is true there; the page sees a change
 * only once it fetches the list again, as with the real one.
 */
function loginServer(initial: ReadonlyArray<HarnessAccountView>) {
  let accounts = initial;
  let shown = initial;
  let auth: ProviderAuthState = {
    instanceId: ProviderInstanceId.make("login"),
    phase: "idle",
    flowId: null,
    authorizationUrl: null,
    expiresAt: null,
    message: null,
    interaction: null,
  };
  const pages = new Set<() => void>();
  const viewers = new Set<(state: ProviderAuthState) => void>();
  const signIn = (patch: Partial<ProviderAuthState>) => {
    auth = { ...auth, ...patch };
    for (const viewer of viewers) viewer(auth);
  };
  const change = (id: string, patch: Partial<HarnessAccountView>) => {
    accounts = accounts.map((account) => (account.id === id ? { ...account, ...patch } : account));
  };
  const showLink = (acceptsCallback: boolean, url = LINK) =>
    signIn({
      phase: "waiting",
      flowId: "flow-1",
      authorizationUrl: url,
      expiresAt: "2026-12-23T14:25:00.000Z",
      interaction: {
        type: "browser",
        id: "flow-1",
        url,
        requiresConsent: false,
        acceptsCallback,
        callbackKind: "code",
      },
    });
  const finish = (id: string, email: string) => {
    change(id, { signedInAs: email });
    signIn({ phase: "succeeded", authorizationUrl: null, interaction: null, expiresAt: null });
  };
  const fetchList = async () => {
    shown = accounts;
    for (const page of pages) page();
    return accounts;
  };
  const logins = {
    add: vi.fn<HarnessLoginsClient["add"]>(async (input) => {
      const added = login("login-new", input.label, null, { reservedFor: input.reservedFor });
      accounts = [...accounts, added];
      await fetchList();
      return added;
    }),
    start: vi.fn<HarnessLoginsClient["start"]>(async () =>
      signIn({ phase: "starting", flowId: "flow-1", message: null }),
    ),
    complete: vi.fn<HarnessLoginsClient["complete"]>(async () =>
      signIn({ phase: "verifying", authorizationUrl: null, interaction: null }),
    ),
    cancel: vi.fn<HarnessLoginsClient["cancel"]>(async () =>
      signIn({ phase: "cancelled", authorizationUrl: null, interaction: null, expiresAt: null }),
    ),
    confirm: vi.fn<HarnessLoginsClient["confirm"]>(async (id, email) => {
      const account = accounts.find((entry) => entry.id === id)!;
      if (account.signedInAs !== email) {
        throw new Error(
          `Now ${account.signedInAs} is signed in, not ${email}. Check it and confirm again.`,
        );
      }
      change(id, {
        identity: { email: account.signedInAs ?? null, organizationId: "org" },
        meter: { ...account.meter, status: "usable" },
      });
      await fetchList();
    }),
    watch: (_id, onState) => {
      viewers.add(onState);
      onState(auth);
      return () => viewers.delete(onState);
    },
    fetchList: vi.fn<HarnessLoginsClient["fetchList"]>(fetchList),
  } satisfies HarnessLoginsClient;
  const remove = vi.fn<NonNullable<HarnessAccountsClient["remove"]>>(async (id) => {
    accounts = accounts.filter((account) => account.id !== id);
    await fetchList();
  });
  return {
    logins,
    remove,
    signIn,
    showLink,
    finish,
    change,
    subscribe: (notify: () => void) => {
      pages.add(notify);
      return () => pages.delete(notify);
    },
    shown: () => shown,
  };
}

/** The page as the owner's device sees it, or as one without the owner's right does. */
function Served(props: {
  readonly server: ReturnType<typeof loginServer>;
  readonly owner?: boolean;
  readonly children?: ReactNode;
}) {
  const { server, owner = true } = props;
  const accounts = useSyncExternalStore(server.subscribe, server.shown);
  const client: HarnessAccountsClient = {
    accounts: { kind: "ready", value: { accounts, switchAt: 0.98, rolloverAt: 0.8 } },
    measure: async () => undefined,
    add: owner ? async () => MAIN : null,
    remove: owner ? server.remove : null,
    setIdentity: owner ? async () => undefined : null,
    markSignedIn: owner ? async () => undefined : null,
    logins: owner ? server.logins : null,
    openAi: null,
  };
  return (
    <HarnessAccountsClientContext.Provider value={client}>
      {props.children ?? <AccountsPage />}
    </HarnessAccountsClientContext.Provider>
  );
}

const card = (id: string) => document.querySelector(`[data-harness-account="${id}"]`)!;
const dialogText = () => document.querySelector('[role="dialog"]')?.textContent ?? "";
const inDialog = (name: string) => page.getByRole("dialog").getByRole("button", { name });

/** The prefix the app ships with: its tickets stay apart, also without an account for them. */
const RESERVED = ALWAYS_RESERVED_TICKET_PREFIXES[0]!;

describe("Accounts & usage", () => {
  it("has the limits read once it shows a computer's accounts, and is silent when that fails", async () => {
    const measure = vi.fn<HarnessAccountsClient["measure"]>(() => Promise.reject(new Error("no")));
    const shows = (accounts: HarnessAccountsClient["accounts"]) => (
      <HarnessAccountsClientContext.Provider
        value={{
          accounts,
          measure,
          add: null,
          remove: null,
          setIdentity: null,
          markSignedIn: null,
          logins: null,
          openAi: null,
        }}
      >
        <AccountsPage />
      </HarnessAccountsClientContext.Provider>
    );
    const ready = () =>
      shows({ kind: "ready", value: { accounts: [MAIN], switchAt: 0.98, rolloverAt: 0.8 } });
    await using screen = await render(shows({ kind: "loading" }));
    expect(measure).not.toHaveBeenCalled();
    await screen.rerender(ready());
    await screen.rerender(ready());
    expect(measure).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[role="alert"]')).toBeNull();
    expect(screen.container.querySelectorAll('[role="meter"]')).toHaveLength(2);
  });

  it("sends the setup token once and never shows it after save", async () => {
    const onAdd = vi.fn<(input: HarnessAccountAddInput) => void>();
    await using _screen = await render(
      <FakeServer onAdd={onAdd}>
        <AccountsPage />
      </FakeServer>,
    );
    await expect.element(page.getByText("Main is near its limit")).toBeVisible();

    await userEvent.click(page.getByRole("button", { name: "Add account" }));
    await userEvent.fill(page.getByRole("textbox", { name: "Name" }), RESERVED);
    await userEvent.fill(page.getByPlaceholder("sk-ant-oat01-…"), TOKEN);
    await userEvent.click(page.getByRole("radio", { name: "Only these tickets", exact: false }));
    await userEvent.fill(
      page.getByRole("textbox", { name: "Signs in as (email)" }),
      "o@example.com",
    );
    await userEvent.click(page.getByRole("dialog").getByRole("button", { name: "Add account" }));

    await vi.waitFor(() => expect(onAdd).toHaveBeenCalledOnce());
    expect(onAdd.mock.calls[0]![0]).toEqual({
      label: RESERVED,
      reservedFor: RESERVED,
      token: TOKEN,
      identity: { email: "o@example.com", organizationId: null },
    });
    // On its card: the rules table names the prefix kept apart without any account for it too.
    await vi.waitFor(() => expect(card("acct-1")?.textContent).toContain(`${RESERVED} only`));
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
    expect(document.documentElement.outerHTML).not.toContain("SENTINEL");
    for (const input of document.querySelectorAll("input")) {
      expect(input.value).not.toContain("SENTINEL");
    }

    await userEvent.click(page.getByRole("button", { name: "Add account" }));
    await expect.element(page.getByPlaceholder("sk-ant-oat01-…")).toHaveValue("");
  });

  it("says when a limit resets today in the chosen time format", () =>
    expectTimeFormatFollowed(async () => {
      using _clock = { [Symbol.dispose]: () => void vi.useRealTimers() };
      vi.setSystemTime(new Date("2026-12-22T14:00:00"));
      const resetsAt = Date.parse("2026-12-22T17:40:00") / 1000;
      const soon: HarnessAccountView = {
        ...MAIN,
        meter: { ...MAIN.meter, fiveHour: { utilization: 0.96, resetsAt }, sevenDay: null },
      };
      const client: HarnessAccountsClient = {
        accounts: { kind: "ready", value: { accounts: [soon], switchAt: 0.98, rolloverAt: 0.8 } },
        measure: async () => undefined,
        add: async () => soon,
        remove: async () => undefined,
        setIdentity: async () => undefined,
        markSignedIn: null,
        logins: null,
        openAi: null,
      };
      await using screen = await render(
        <HarnessAccountsClientContext.Provider value={client}>
          <AccountsPage />
        </HarnessAccountsClientContext.Provider>,
      );
      // The headline and the meter both say it.
      const resets = screen.container.textContent?.match(/resets \d+:\d\d(\s[AP]M)?/g) ?? [];
      expect(resets).toHaveLength(2);
      expect(resets[0]).toBe(resets[1]);
      return resets[0];
    }));

  it("offers Signed in again on a signed-out account only, to the owner", async () => {
    const markSignedIn = vi.fn(async (_accountId: string) => undefined);
    const spare: HarnessAccountView = {
      ...MAIN,
      id: "spare",
      label: "Spare",
      kind: "token",
      meter: { ...MAIN.meter, fiveHour: null, sevenDay: null },
    };
    const signedOut: HarnessAccountView = {
      ...MAIN,
      meter: { ...MAIN.meter, status: "needsSignIn", updatedAt: 1 },
    };
    const client = (owner: boolean): HarnessAccountsClient => ({
      accounts: {
        kind: "ready",
        value: { accounts: [signedOut, spare], switchAt: 0.98, rolloverAt: 0.8 },
      },
      measure: async () => undefined,
      add: async () => spare,
      remove: async () => undefined,
      setIdentity: async () => undefined,
      markSignedIn: owner ? markSignedIn : null,
      logins: null,
      openAi: null,
    });
    const button = () =>
      document.querySelectorAll("[data-harness-account] button[data-signed-in-again]");

    await using screen = await render(
      <HarnessAccountsClientContext.Provider value={client(true)}>
        <AccountsPage />
      </HarnessAccountsClientContext.Provider>,
    );
    await expect.element(page.getByRole("button", { name: "Signed in again" })).toBeVisible();
    expect(button()).toHaveLength(1);
    expect(
      button()[0]!.closest("[data-harness-account]")?.getAttribute("data-harness-account"),
    ).toBe("main");
    await userEvent.click(page.getByRole("button", { name: "Signed in again" }));
    await vi.waitFor(() => expect(markSignedIn).toHaveBeenCalledExactlyOnceWith("main"));

    await screen.rerender(
      <HarnessAccountsClientContext.Provider value={client(false)}>
        <AccountsPage />
      </HarnessAccountsClientContext.Provider>,
    );
    await vi.waitFor(() => expect(button()).toHaveLength(0));
  });

  it("adds a login: link, confirm, then who it is", async () => {
    const server = loginServer([MAIN_NOW]);
    await using _screen = await render(<Served server={server} />);
    await userEvent.dblClick(page.getByRole("button", { name: "Add account" }));
    await userEvent.click(page.getByRole("radio", { name: "With Chrome", exact: false }));
    await userEvent.fill(page.getByRole("textbox", { name: "Name" }), RESERVED);
    await userEvent.click(page.getByRole("radio", { name: "Only these tickets", exact: false }));
    await userEvent.click(inDialog("Create"));
    await vi.waitFor(() =>
      expect(server.logins.add).toHaveBeenCalledExactlyOnceWith({
        label: RESERVED,
        reservedFor: RESERVED,
      }),
    );

    await userEvent.click(inDialog("Sign in"));
    await vi.waitFor(() =>
      expect(server.logins.start).toHaveBeenCalledExactlyOnceWith("login-new"),
    );
    server.showLink(false);
    await expect.element(inDialog("Copy link")).toBeVisible();
    await expect
      .element(page.getByText("Paste this link into the Chrome window of this account."))
      .toBeVisible();
    // Opening it here would sign in with the wrong Chrome profile.
    expect(document.querySelector('[role="dialog"] a')).toBeNull();
    await expect.element(page.getByRole("button", { name: /open/i })).not.toBeInTheDocument();

    server.finish("login-new", "it@example.com");
    await expect
      .element(page.getByText("Signed in as it@example.com. Use this account?"))
      .toBeVisible();
    expect(server.logins.confirm).not.toHaveBeenCalled();
    await userEvent.click(inDialog("Use it"));
    await vi.waitFor(() =>
      expect(server.logins.confirm).toHaveBeenCalledExactlyOnceWith("login-new", "it@example.com"),
    );
    await expect.element(page.getByText("Resolver Credentials", { exact: false })).toBeVisible();
    expect(dialogText()).toContain("sign it in as it@example.com");
    // The second click of a double click on "Use it" lands on the button that took its place.
    inDialog("Done")
      .element()
      .dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 2 }));
    await userEvent.click(inDialog("Done"));
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
    expect(card("login-new").textContent).toContain("Signed in as it@example.com");
    expect(card("login-new").textContent).not.toContain("Not in use yet");
  });

  it("asks for a code only when one is needed", async () => {
    const server = loginServer([MAIN_NOW, login("login-def", RESERVED, null)]);
    await using _screen = await render(<Served server={server} />);
    await userEvent.click(page.getByRole("button", { name: "Sign in" }));
    server.showLink(false);
    await expect.element(inDialog("Copy link")).toBeVisible();
    expect(document.querySelector('[role="dialog"] input[type="password"]')).toBeNull();

    server.showLink(true);
    await userEvent.fill(page.getByLabelText("Code from claude.ai"), "made-up-code");
    server.logins.complete.mockRejectedValueOnce(new Error("Paste the code that claude.ai shows."));
    await userEvent.keyboard("{Enter}");
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent("Paste the code that claude.ai shows.");
    await userEvent.click(inDialog("Send code"));
    await vi.waitFor(() => expect(server.logins.complete).toHaveBeenCalledTimes(2));
    expect(server.logins.complete).toHaveBeenLastCalledWith("login-def", "flow-1", "made-up-code");
    expect(document.documentElement.outerHTML).not.toContain("made-up-code");

    // Not a page of Claude's: its address is named, and nothing goes on with it.
    server.showLink(true, "https://claude.ai.example.test/oauth/authorize");
    await vi.waitFor(() =>
      expect(dialogText()).toContain("https://claude.ai.example.test/oauth/authorize"),
    );
    expect(dialogText()).not.toMatch(/Copy link|Paste this link|Send code/);
    await expect.element(inDialog("Cancel sign-in")).toBeEnabled();
  });

  it("names who signed in only from a list fetched after the sign-in", async () => {
    const def = login("login-def", RESERVED, "old@example.com", {
      meter: { ...MAIN.meter, status: "needsSignIn" },
    });
    const server = loginServer([MAIN_NOW, def]);
    await using _screen = await render(<Served server={server} />);
    await userEvent.click(page.getByRole("button", { name: "Sign in", exact: true }));
    await userEvent.click(inDialog("Sign in"));
    server.showLink(false);
    await expect.element(inDialog("Copy link")).toBeVisible();

    let answer = () => {};
    server.logins.fetchList.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answer = () => resolve([MAIN_NOW, { ...def, signedInAs: "new@example.com" }]);
        }),
    );
    server.finish("login-def", "new@example.com");
    await expect.element(page.getByText("Checking who signed in…")).toBeVisible();
    await expect.element(inDialog("Use it")).not.toBeInTheDocument();
    answer();
    await expect
      .element(page.getByText("Signed in as new@example.com. Use this account?"))
      .toBeVisible();
    expect(dialogText()).toContain("old@example.com");
  });

  it("asks again with the new name when somebody else signed in before Use it", async () => {
    const def = login("login-def", RESERVED, "right@example.com", {
      signedInAs: "wrong@example.com",
      meter: { ...MAIN.meter, status: "needsSignIn" },
    });
    const server = loginServer([MAIN_NOW, def]);
    await using _screen = await render(<Served server={server} />);
    await userEvent.click(page.getByRole("button", { name: "Confirm" }));
    await expect
      .element(page.getByText("Signed in as wrong@example.com. Use this account?"))
      .toBeVisible();

    // The confirmed person again, so nothing but the refusal says there is still a question.
    server.change("login-def", { signedInAs: "right@example.com" });
    await userEvent.click(inDialog("Use it"));
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent(
        "Now right@example.com is signed in, not wrong@example.com. Check it and confirm again.",
      );
    await expect
      .element(page.getByText("Signed in as right@example.com. Use this account?"))
      .toBeVisible();
    // Other refusals send the owner to the sign-in, for the same person too.
    await expect.element(inDialog("Sign in again")).toBeEnabled();

    await userEvent.click(inDialog("Use it"));
    await expect.element(inDialog("Done")).toBeVisible();
    expect(server.logins.confirm.mock.calls).toEqual([
      ["login-def", "wrong@example.com"],
      ["login-def", "right@example.com"],
    ]);
    expect(server.logins.start).not.toHaveBeenCalled();
  });

  it("picks the sign-in up again where it was when the dialog closed", async () => {
    const server = loginServer([MAIN_NOW, login("login-def", RESERVED, null)]);
    await using screen = await render(<Served server={server} />);
    await userEvent.click(page.getByRole("button", { name: "Sign in" }));
    await userEvent.click(inDialog("Sign in"));
    server.showLink(false);
    await expect.element(inDialog("Copy link")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
    expect(server.logins.cancel).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await expect.element(inDialog("Copy link")).toBeVisible();
    await userEvent.click(inDialog("Cancel sign-in"));
    await vi.waitFor(() =>
      expect(server.logins.cancel).toHaveBeenCalledExactlyOnceWith("login-def", "flow-1"),
    );
    await expect.element(page.getByText("Sign-in cancelled.")).toBeVisible();

    server.signIn({ phase: "failed", message: "Sign-in expired. Start again." });
    await expect.element(page.getByText("Sign-in expired. Start again.")).toBeVisible();
    await expect.element(inDialog("Sign in")).toBeEnabled();
    await userEvent.keyboard("{Escape}");
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());

    // Signed in while nobody looked: the owner still confirms.
    server.finish("login-def", "it@example.com");
    await userEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await expect.element(inDialog("Use it")).toBeVisible();
  });

  it("each card says when its own Chrome did not answer", async () => {
    using _clock = { [Symbol.dispose]: () => void vi.useRealTimers() };
    vi.setSystemTime(new Date("2026-12-23T15:00:00"));
    const at = (time: string) => Date.parse(`2026-12-23T${time}:00`) / 1000;
    const server = loginServer([
      { ...MAIN_NOW, chrome: { state: "answered", at: at("09:41") } },
      login("login-def", RESERVED, "it@example.com", {
        chrome: { state: "missing", at: at("08:25") },
      }),
      login("login-spare", "Spare", "spare@example.com"),
      login("login-half", "Half", null),
      login("login-other", "Other", "right@example.com", {
        signedInAs: "wrong@example.com",
        meter: { ...MAIN.meter, status: "needsSignIn" },
      }),
    ]);
    await using _screen = await render(<Served server={server} />);
    expect(card("main").textContent).toContain("Signed in as main@example.comThis week");
    expect(card("login-def").textContent).toMatch(
      /Signed in as it@example\.com · Chrome did not answer 0?8:25/,
    );
    expect(card("login-spare").textContent).not.toContain("Chrome");
    expect(card("login-half").textContent).toContain("Not in use yet");
    expect(card("login-other").textContent).toContain(
      "Signed in as wrong@example.com, not right@example.com",
    );
  });

  it("signing in again warns that chats stop", async () => {
    const server = loginServer([MAIN_NOW, login("login-def", RESERVED, "it@example.com")]);
    await using _screen = await render(<Served server={server} />);
    await userEvent.click(page.getByRole("button", { name: "Sign in" }));
    await expect
      .element(
        page.getByText("Chats running on this account stop. Write in them to go on.", {
          exact: false,
        }),
      )
      .toBeVisible();
    expect(server.logins.start).not.toHaveBeenCalled();
    await userEvent.click(inDialog("Sign in"));
    server.showLink(false);
    await expect.element(inDialog("Copy link")).toBeVisible();
    server.finish("login-def", "it@example.com");
    // The same person too: only this clears a signed-out mark.
    await userEvent.click(inDialog("Use it"));
    await vi.waitFor(() => expect(server.logins.confirm).toHaveBeenCalledOnce());
  });

  it.each([
    ["Mac B", MAC_B],
    ["this Mac", null],
  ])(
    "names the computer it shows, %s, wherever it says where a sign-in is",
    async (name, picked) => {
      // An older server does not tell who.
      const { signedInAs: _, ...old } = login("login-old", "Old", null);
      const server = loginServer([
        { ...MAIN_NOW, signedInAs: null },
        old,
        login("login-new", "New", null),
        login("login-gone", "Gone", "gone@example.com", { reservedFor: RESERVED }),
      ]);
      await using _screen = await render(
        <RegistryContext
          value={knownComputers({ a: "connected", b: "connected" }, [[pickedComputerAtom, picked]])}
        >
          <Served server={server} />
        </RegistryContext>,
      );
      expect(card("main").textContent).toContain(`Signed in on ${name}`);
      expect(card("login-old").textContent).toContain(`Signed in on ${name} · Chrome`);

      await userEvent.click([...card("login-gone").querySelectorAll("button")].at(-1)!);
      await expect
        .element(
          page.getByText(`Its sign-in on ${name} is removed. ${RESERVED} tickets`, {
            exact: false,
          }),
        )
        .toBeVisible();
      await userEvent.click(page.getByRole("button", { name: "Cancel" }));

      await userEvent.click(page.getByRole("button", { name: "Sign in" }).first());
      const stays = page.getByText(`Its sign-in stays on ${name}.`);
      if (picked === null) await expect.element(stays).not.toBeInTheDocument();
      else await expect.element(stays).toBeVisible();
      await userEvent.keyboard("{Escape}");
      await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();

      await userEvent.click(page.getByRole("button", { name: "Add account" }));
      await expect
        .element(page.getByText(`With Chrome (signs in on ${name})`, { exact: true }))
        .toBeVisible();
    },
  );

  it("a refused removal says why", async () => {
    const server = loginServer([
      MAIN_NOW,
      login("login-def", RESERVED, "it@example.com", { reservedFor: RESERVED }),
      login("login-spare", "Spare", "spare@example.com"),
    ]);
    await using _screen = await render(<Served server={server} />);
    const removeOn = async (id: string) =>
      userEvent.click([...card(id).querySelectorAll("button")].at(-1)!);
    server.remove.mockRejectedValueOnce(
      new Error(`Chats still run on the ${RESERVED} login. Stop them first.`),
    );
    await removeOn("login-def");
    await expect
      .element(
        page.getByText(
          `Its sign-in on this Mac is removed. ${RESERVED} tickets do not run until another ${RESERVED} login is signed in.`,
        ),
      )
      .toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Remove account" }));
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent(`Chats still run on the ${RESERVED} login. Stop them first.`);
    expect(card("login-def")).not.toBeNull();

    await userEvent.click(page.getByRole("button", { name: "Cancel" }));
    await removeOn("login-spare");
    await expect
      .element(
        page.getByText("Its chats go on with another account and its Chrome.", { exact: false }),
      )
      .toBeVisible();
    await expect.element(page.getByRole("alert")).not.toBeInTheDocument();
    await userEvent.click(page.getByRole("button", { name: "Remove account" }));
    await vi.waitFor(() => expect(card("login-spare")).toBeNull());
  });

  const token = (reservedFor: string): HarnessAccountView => ({
    ...MAIN,
    id: "acct-1",
    label: `${reservedFor} night`,
    kind: "token",
    reservedFor,
    signedInAs: null,
    chrome: null,
  });
  const second = (reservedFor: string, status: HarnessAccountView["meter"]["status"]) =>
    login("login-second", "Second", "second@example.com", {
      reservedFor,
      meter: { ...MAIN.meter, status },
    });

  // As the server routes: the shipped one stays reserved without any account, another prefix only with one.
  it.each([
    [
      RESERVED,
      null,
      `${RESERVED} tickets do not run until another ${RESERVED} login is signed in.`,
    ],
    [
      RESERVED,
      token(RESERVED),
      `${RESERVED} chats that need Chrome do not run until another ${RESERVED} login is signed in, the others go on.`,
    ],
    ["ACM", null, "ACM tickets go on with Main and the other open accounts, and their Chrome."],
    [
      "ACM",
      token("ACM"),
      "ACM chats that need Chrome do not run until another ACM login is signed in, the others go on.",
    ],
    [
      "ACM",
      second("ACM", "needsSignIn"),
      "ACM tickets do not run until another ACM login is signed in.",
    ],
    ["ACM", second("ACM", "usable"), "Its chats go on with another account and its Chrome."],
  ] as const)(
    "removing the %s login tells what its tickets do (%#)",
    async (prefix, left, then) => {
      const server = loginServer([
        MAIN_NOW,
        login("login-gone", "Gone", "gone@example.com", { reservedFor: prefix }),
        ...(left === null ? [] : [left]),
      ]);
      await using _screen = await render(<Served server={server} />);
      await userEvent.click([...card("login-gone").querySelectorAll("button")].at(-1)!);
      await expect
        .element(page.getByText(`Its sign-in on this Mac is removed. ${then}`))
        .toBeVisible();
    },
  );

  const MOVES =
    "Its token is deleted from Keychain. Sessions on it move to another account; a session pinned to it no longer runs.";
  it.each([
    [
      RESERVED,
      null,
      `Its token is deleted from Keychain. ${RESERVED} tickets do not run until another ${RESERVED} account is added or signed in.`,
    ],
    [RESERVED, second(RESERVED, "usable"), MOVES],
    ["ACM", null, MOVES],
    [
      "ACM",
      second("ACM", "needsSignIn"),
      "Its token is deleted from Keychain. ACM tickets do not run until another ACM account is added or signed in.",
    ],
  ] as const)(
    "removing the %s token tells what its tickets do (%#)",
    async (prefix, left, text) => {
      const server = loginServer([MAIN_NOW, token(prefix), ...(left === null ? [] : [left])]);
      await using _screen = await render(<Served server={server} />);
      await userEvent.click([...card("acct-1").querySelectorAll("button")].at(-1)!);
      await expect.element(page.getByText(text)).toBeVisible();
    },
  );

  const rulesRows = () => {
    const table = page
      .getByRole("heading", { name: "Which account runs what" })
      .element()
      .closest("section")!;
    return [...table.lastElementChild!.children].slice(1).map((row) => row.textContent ?? "");
  };

  it("the rules table keeps the tickets of a prefix kept apart off Main while no account takes them", async () => {
    await using _screen = await render(<Served server={loginServer([MAIN_NOW])} />);
    const rows = rulesRows();
    expect(rows[0]).toContain(`${RESERVED}-*`);
    expect(rows[0]).toContain(`Nothing until you add a ${RESERVED} account`);
    expect(rows[1]).toContain("Main (signed in)");
    expect(rows[2]).toBe("3Anything elseMain");
    expect(rows).toHaveLength(3);
  });

  it("the rules table names the logins per prefix and the open ones", async () => {
    const server = loginServer([
      MAIN_NOW,
      token(RESERVED),
      login("login-def", RESERVED, "it@example.com", { reservedFor: RESERVED }),
      login("login-spare", "Spare", "spare@example.com"),
      login("login-half", "Half", null),
      // Signed out, so nothing starts there, but ACM stays its prefix.
      second("ACM", "needsSignIn"),
      login("login-out", "Out", "out@example.com", {
        meter: { ...MAIN.meter, status: "needsSignIn" },
      }),
    ]);
    await using _screen = await render(<Served server={server} />);
    const rows = rulesRows();
    // The first match wins, so a Chrome chat must meet its login before the token account.
    expect(rows[0]).toContain(`${RESERVED}-*`);
    expect(rows[0]).toContain(`${RESERVED} (signed in)`);
    expect(rows[1]).toContain("ACM-*");
    expect(rows[1]).toContain("Nothing until Second is signed in");
    expect(rows[2]).toContain(`${RESERVED} night, ${RESERVED} only`);
    expect(rows[3]).toContain("Second only");
    expect(rows[4]).toContain("Main, Spare, most room first");
    expect(rows.at(-1)).toContain("Most headroom of Main, Spare");
    expect(rows).toHaveLength(7);
  });

  it("says where chats move only when there is another account for them", async () => {
    const acm = login("login-acm", "ACM", "acm@example.com", { reservedFor: "ACM" });
    const spare = login("login-spare", "Spare", "spare@example.com");
    const texts = async (accounts: ReadonlyArray<HarnessAccountView>) => {
      await using screen = await render(<Served server={loginServer(accounts)} />);
      return screen.container.textContent;
    };
    // The one of a prefix takes no other tickets.
    expect(await texts([MAIN_NOW, acm])).not.toMatch(/\bmoves\b/iu);
    const both = await texts([MAIN_NOW, spare]);
    expect(both).toMatch(/moves to (?:Main|Spare) at 98%/u);
  });

  it("a device without the owner's right sees the accounts, no buttons and no link", async () => {
    const server = loginServer([
      MAIN_NOW,
      login("login-def", RESERVED, null, { reservedFor: RESERVED }),
      { ...MAIN, id: "acct-1", label: "Night", kind: "token", signedInAs: null, chrome: null },
    ]);
    server.showLink(false);
    await using screen = await render(<Served server={server} owner={false} />);
    expect(document.querySelectorAll("[data-harness-account]")).toHaveLength(3);
    expect(document.querySelectorAll("[data-harness-account] button")).toHaveLength(0);
    await expect.element(page.getByRole("button", { name: "Add account" })).not.toBeInTheDocument();
    expect(document.documentElement.outerHTML).not.toContain("oauth/authorize");

    // The right is taken away while the dialog is open.
    await screen.rerender(<Served server={server} />);
    await userEvent.click(page.getByRole("button", { name: "Sign in" }));
    await expect.element(inDialog("Copy link")).toBeVisible();
    await screen.rerender(<Served server={server} owner={false} />);
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
  });

  it("six accounts fit, wide and narrow, on both pages", async () => {
    const size = { width: window.innerWidth, height: window.innerHeight };
    await using _viewport = {
      [Symbol.asyncDispose]: () => page.viewport(size.width, size.height),
    };
    const long = "an-exceptionally-long-address-of-somebody@a-very-long-company-name.example.com";
    const server = loginServer([
      MAIN_NOW,
      ...["a", "b", "c", "d"].map((id) =>
        login(`login-${id}`, `A very long account name ${id}`, long, {
          reservedFor: "LONGPREFIX",
          signedInAs: id === "a" ? `other-${long}` : long,
          meter: MAIN.meter,
          chrome: { state: "missing", at: 1_798_000_000 },
        }),
      ),
      login("login-e", "E", null),
    ]);
    const overflowing = () =>
      [
        ...document.querySelectorAll<HTMLElement>(
          "[data-harness-content], [data-harness-content] *",
        ),
      ]
        .filter((element) => element.scrollWidth > element.clientWidth + 1)
        .filter((element) => getComputedStyle(element).display !== "inline")
        .map((element) => `${element.tagName} ${element.textContent?.slice(0, 40)}`);
    for (const width of [1280, 390]) {
      await page.viewport(width, 800);
      await using accounts = await render(<Served server={server} />);
      expect(accounts.container.querySelectorAll("[data-harness-account]")).toHaveLength(6);
      // One line in place of the empty bars of the one that nobody used yet.
      expect(accounts.getByText("Not measured yet").elements()).toHaveLength(1);
      expect(overflowing()).toEqual([]);
    }
  });
});
