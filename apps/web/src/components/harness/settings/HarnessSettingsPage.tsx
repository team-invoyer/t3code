import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import { Link } from "@tanstack/react-router";
import { liveComputerOf, takesFrom } from "@t3tools/client-runtime/harness/live-computer";
import type {
  HarnessNamedComputer,
  HarnessPushSettings,
  ServerSettings,
} from "@t3tools/contracts/settings";
import * as Atom from "effect/reactivity/Atom";
import { T, useGT, useMessages } from "gt-react";
import { use, useState, useSyncExternalStore, type ReactNode } from "react";

import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Switch } from "~/components/ui/switch";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { isElectron } from "~/env";
import {
  getClientSettings,
  updateClientSettings,
  usePrimarySettings,
  useUpdateEnvironmentSettings,
} from "~/hooks/useSettings";
import { setAppearanceMode, useTheme } from "~/hooks/useTheme";
import { steady } from "~/lib/steadyPresses";
import { cn } from "~/lib/utils";
import { localEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { hasMcpFailuresAtom } from "~/state/presentation";
import { serverEnvironment } from "~/state/server";
import { hasDesktopNotifications, hasNotificationSound } from "~/threadNotifications";
import { formatUpcomingTimestamp } from "~/timestampFormat";

import { type HarnessDataState } from "../accounts/harnessAccountsClient";
import { HarnessPage } from "../accounts/HarnessParts";
import {
  useChosenComputerId,
  useComputerLabel,
  useComputers,
  useOtherComputer,
  useSeveralComputers,
} from "../computers";
import { AllowLiveWork, TakenFrom } from "../live/AllowLiveWork";
import { chooseLiveComputer, shareLiveComputer, useLiveComputer } from "../live/liveComputer";
import { HarnessDot } from "../shell/HarnessSidebar";
import { useHarnessSettingsClient, type ClaudeModelChoice } from "./harnessSettingsClient";

const SECTIONS = [
  "claude",
  "invoyer",
  "projects",
  "onepassword",
  "notifications",
  "phone",
  "live",
  "appearance",
] as const;
type SectionId = (typeof SECTIONS)[number];

const sectionAnchor = (id: SectionId) => `harness-settings-${id}`;

function Section(props: {
  readonly id: SectionId;
  readonly title: string;
  readonly children: ReactNode;
}) {
  return (
    <section id={sectionAnchor(props.id)} className="flex scroll-mt-5 flex-col gap-2">
      <h2 className="text-harness-nav font-semibold text-label-primary">{props.title}</h2>
      <div className="flex flex-col rounded-harness-card border border-border px-3 [&>*:last-child]:border-b-0">
        {props.children}
      </div>
    </section>
  );
}

function Row(props: {
  readonly label: string;
  readonly note?: ReactNode;
  /** Moves the controls to a second line where they do not fit beside the label. */
  readonly wraps?: boolean;
  readonly children?: ReactNode;
}) {
  return (
    <div
      className={cn(
        "flex min-h-10 shrink-0 items-center gap-3 border-b border-border py-1.5",
        props.wraps && "flex-wrap justify-end",
      )}
    >
      <div
        className={cn(
          "flex min-w-0 grow flex-wrap items-center gap-x-2",
          props.wraps && "basis-64",
        )}
      >
        <p className="shrink-0 text-harness-nav font-medium text-label-primary">{props.label}</p>
        {props.note ? <p className="min-w-0 text-label-secondary">{props.note}</p> : null}
      </div>
      {props.children}
    </div>
  );
}

/** The way to a page the row's label names already. */
function PageLink(props: {
  readonly to: "/accounts" | "/settings/tools" | "/settings/connections";
  readonly label: string;
}) {
  return (
    <Link
      to={props.to}
      aria-label={props.label}
      className="shrink-0 text-accent-text hover:underline"
    >
      <T>Open →</T>
    </Link>
  );
}

function StatusDot({
  tone,
  children,
}: {
  tone: "success" | "warning" | "muted";
  children: ReactNode;
}) {
  return (
    <span className="flex items-center gap-1.5 text-label-secondary">
      <span
        aria-hidden="true"
        className={cn(
          "size-1.5 shrink-0 rounded-full",
          tone === "success" ? "bg-success" : tone === "warning" ? "bg-warning" : "bg-input",
        )}
      />
      {children}
    </span>
  );
}

function NotServed<A>({
  state,
  children,
}: {
  state: HarnessDataState<A>;
  children: (value: A) => ReactNode;
}) {
  if (state.kind === "ready") return children(state.value);
  if (state.kind === "failed") return <span className="text-destructive">{state.detail}</span>;
  if (state.kind === "loading") return <StatusDot tone="muted">…</StatusDot>;
  return (
    <span className="text-label-tertiary">
      <T>Not served by this server yet</T>
    </span>
  );
}

/** A write-only secret field: what was typed is cleared on save and never shown again. */
function SecretReplace(props: {
  readonly label: string;
  readonly placeholder: string;
  readonly onSave: (value: string) => Promise<void>;
  readonly onDone: () => void;
}) {
  const gt = useGT();
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const save = async () => {
    setSaving(true);
    setError(null);
    // Promise callbacks, not try/finally: React Compiler skips components with `finally`.
    await props.onSave(value).then(
      () => {
        setValue("");
        props.onDone();
      },
      (cause: unknown) =>
        setError(cause instanceof Error ? cause.message : gt`The request failed.`),
    );
    setSaving(false);
  };
  return (
    <div className="flex flex-col gap-1.5 border-b border-border py-2">
      <div className="flex items-center gap-2">
        <Input
          size="compact"
          font="mono"
          type="password"
          autoComplete="off"
          spellCheck={false}
          className="grow"
          aria-label={props.label}
          placeholder={props.placeholder}
          value={value}
          onChange={(event) => setValue(event.target.value)}
        />
        <Button size="xs-pill" variant="outline" onClick={props.onDone}>
          <T>Cancel</T>
        </Button>
        <Button size="xs-pill" disabled={saving || value.trim() === ""} onClick={() => void save()}>
          <T>Save to Keychain</T>
        </Button>
      </div>
      {error ? (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}

const CLAUDE_DEFAULT = "claude-default";

function ClaudeModelSelect(props: {
  readonly choice: ClaudeModelChoice;
  readonly onChange: (model: string | null) => void;
}) {
  const gt = useGT();
  const { selected, models } = props.choice;
  // A saved model the server no longer lists stays visible rather than reading as the default.
  const options =
    selected === null || models.some((model) => model.slug === selected)
      ? models
      : [...models, { slug: selected, name: selected }];
  const label = (value: string) =>
    value === CLAUDE_DEFAULT
      ? gt`Claude default`
      : (options.find((model) => model.slug === value)?.name ?? value);
  return (
    <Select
      value={selected ?? CLAUDE_DEFAULT}
      onValueChange={(value) => {
        if (typeof value === "string") props.onChange(value === CLAUDE_DEFAULT ? null : value);
      }}
    >
      <SelectTrigger size="sm" className="w-56" aria-label={gt`Session model`}>
        <SelectValue>{(value: string) => label(value)}</SelectValue>
      </SelectTrigger>
      <SelectPopup align="end" alignItemWithTrigger={false}>
        {[CLAUDE_DEFAULT, ...options.map((model) => model.slug)].map((value) => (
          <SelectItem key={value} hideIndicator value={value}>
            {label(value)}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

function ClaudeSection() {
  const gt = useGT();
  const client = useHarnessSettingsClient();
  const mcpFailed = useAtomValue(hasMcpFailuresAtom);
  return (
    <Section id="claude" title={gt`Claude`}>
      <Row label={gt`Accounts`}>
        <PageLink to="/accounts" label={gt`Accounts & usage`} />
      </Row>
      <Row label={gt`Session model`}>
        <NotServed state={client.claudeModel}>
          {(choice) => <ClaudeModelSelect choice={choice} onChange={client.setClaudeModel} />}
        </NotServed>
      </Row>
      <Row label={gt`MCP servers`}>
        <span className="flex shrink-0 items-center gap-2" data-harness-mcp-servers="">
          {mcpFailed ? <HarnessDot tone="warning" /> : null}
          <PageLink to="/settings/tools" label={gt`MCP servers`} />
        </span>
      </Row>
    </Section>
  );
}

function InvoyerSection() {
  const gt = useGT();
  const client = useHarnessSettingsClient();
  const replace = client.replaceInvoyerToken;
  const [replacing, setReplacing] = useState(false);
  return (
    <Section id="invoyer" title={gt`Invoyer`}>
      <Row label={gt`API token`}>
        <NotServed state={client.invoyer}>
          {(invoyer) => (
            <>
              <span className="font-mono text-label-secondary">
                {invoyer.connected ? "••••••••••••" : gt`none`}
              </span>
              {replace === null ? null : (
                <Button size="xs-pill" variant="secondary" onClick={() => setReplacing(true)}>
                  {invoyer.connected ? <T>Replace</T> : <T>Add</T>}
                </Button>
              )}
            </>
          )}
        </NotServed>
      </Row>
      {replacing && replace !== null ? (
        <SecretReplace
          label={gt`Invoyer API token`}
          placeholder={gt`Paste the new token`}
          onSave={replace}
          onDone={() => setReplacing(false)}
        />
      ) : null}
      <Row label={gt`Connection`}>
        <NotServed state={client.invoyer}>
          {(invoyer) =>
            invoyer.account !== null ? (
              <StatusDot tone="success">{gt`Signed in as ${{ account: invoyer.account }}`}</StatusDot>
            ) : (
              <StatusDot tone="warning">
                {invoyer.detail ?? (invoyer.connected ? gt`Token refused` : gt`Not connected`)}
              </StatusDot>
            )
          }
        </NotServed>
      </Row>
    </Section>
  );
}

function ProjectsSection() {
  const gt = useGT();
  const client = useHarnessSettingsClient();
  const [editing, setEditing] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const save = async (root: string) => {
    setError(null);
    try {
      await client.setProjectsRoot(root);
      setEditing(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : gt`The request failed.`);
    }
  };
  return (
    <Section id="projects" title={gt`Projects`}>
      <Row label={gt`Projects root folder`} note={gt`Doesn't move existing folders.`}>
        <NotServed state={client.projectsRoot}>
          {(root) =>
            editing === null ? (
              <>
                <span className="font-mono text-label-secondary">{root}</span>
                <Button size="xs-pill" variant="secondary" onClick={() => setEditing(root)}>
                  <T>Change…</T>
                </Button>
              </>
            ) : (
              <>
                <Input
                  size="compact"
                  font="mono"
                  className="w-56"
                  aria-label={gt`Projects root folder`}
                  value={editing}
                  onChange={(event) => setEditing(event.target.value)}
                />
                <Button size="xs-pill" variant="outline" onClick={() => setEditing(null)}>
                  <T>Cancel</T>
                </Button>
                <Button
                  size="xs-pill"
                  disabled={editing.trim() === ""}
                  onClick={() => void save(editing)}
                >
                  <T>Save</T>
                </Button>
              </>
            )
          }
        </NotServed>
      </Row>
      {error ? (
        <p role="alert" className="border-b border-border py-2 text-destructive">
          {error}
        </p>
      ) : null}
    </Section>
  );
}

const NOT_KNOWN = Atom.make((): ServerSettings | null => null);

/** A setting that each computer keeps for itself; null until the shown one told it. */
function useServerSetting<T>(select: (settings: ServerSettings) => T): T | null {
  const other = useOtherComputer();
  const here = usePrimarySettings(select);
  const there = useAtomValue(
    other === null ? NOT_KNOWN : serverEnvironment.settingsValueAtom(other.environmentId),
  );
  if (other === null) return here;
  return there === null ? null : select(there);
}

/** A server setting shown as text, edited in place. */
function TextSettingRow(props: {
  readonly label: string;
  readonly note?: string;
  /** Null while it is not known: it can't be changed then. */
  readonly value: string | null;
  readonly placeholder: string;
  readonly onSave: (value: string) => void;
}) {
  const gt = useGT();
  const { value } = props;
  const [editing, setEditing] = useState<string | null>(null);
  return (
    <Row label={props.label} note={props.note}>
      {editing === null ? (
        <>
          <span className="font-mono text-label-secondary">
            {value === null ? "…" : value === "" ? gt`not set` : value}
          </span>
          <Button
            size="xs-pill"
            variant="secondary"
            disabled={value === null}
            onClick={() => setEditing(value)}
          >
            <T>Change…</T>
          </Button>
        </>
      ) : (
        <>
          <Input
            size="compact"
            font="mono"
            className="w-56"
            spellCheck={false}
            aria-label={props.label}
            placeholder={props.placeholder}
            value={editing}
            onChange={(event) => setEditing(event.target.value)}
          />
          <Button size="xs-pill" variant="outline" onClick={() => setEditing(null)}>
            <T>Cancel</T>
          </Button>
          <Button
            size="xs-pill"
            onClick={() => {
              props.onSave(editing.trim());
              setEditing(null);
            }}
          >
            <T>Save</T>
          </Button>
        </>
      )}
    </Row>
  );
}

function OnePasswordSection() {
  const gt = useGT();
  const m = useMessages();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const client = useHarnessSettingsClient();
  const [error, setError] = useState<string | null>(null);
  const opPath = useServerSetting((settings) => settings.harnessOpPath);
  const vaultId = useServerSetting((settings) => settings.harnessVaultId);
  const updateSettings = useUpdateEnvironmentSettings(useChosenComputerId());
  return (
    <Section id="onepassword" title={gt`1Password`}>
      <Row label={gt`Vault access`}>
        <NotServed state={client.credentials}>
          {(status) =>
            status.unlockedUntil === null ? (
              <StatusDot tone="muted">
                <T>Locked</T>
              </StatusDot>
            ) : (
              <>
                <StatusDot tone="success">
                  {gt`Unlocked until ${{
                    time: formatUpcomingTimestamp(
                      status.unlockedUntil,
                      timestampFormat,
                      undefined,
                      undefined,
                      m,
                    ),
                  }}`}
                </StatusDot>
                <Button
                  size="xs-pill"
                  variant="secondary"
                  onClick={() => {
                    setError(null);
                    client.lockCredentials().catch((cause: unknown) => {
                      setError(cause instanceof Error ? cause.message : String(cause));
                    });
                  }}
                >
                  <T>Lock now</T>
                </Button>
              </>
            )
          }
        </NotServed>
      </Row>
      <TextSettingRow
        label={gt`1Password CLI`}
        value={opPath}
        placeholder="/opt/homebrew/bin/op"
        onSave={(value) => updateSettings({ harnessOpPath: value })}
      />
      <TextSettingRow
        label={gt`Vault id`}
        note={gt`From op vault list.`}
        value={vaultId}
        placeholder={gt`26 lowercase letters and digits`}
        onSave={(value) => updateSettings({ harnessVaultId: value })}
      />
      {error ? (
        <p role="alert" className="py-2 text-destructive">
          {error}
        </p>
      ) : null}
    </Section>
  );
}

/** Plain HTTP counts as unsupported: browsers refuse there without asking. */
const notificationPermission = () =>
  typeof Notification === "undefined" || !window.isSecureContext
    ? "unsupported"
    : Notification.permission;

/** The answer can also change in the browser's own settings, which the page is not told about. */
function onWindowFocus(listener: () => void) {
  window.addEventListener("focus", listener);
  return () => window.removeEventListener("focus", listener);
}

function NotificationsSection() {
  const gt = useGT();
  const mode = usePrimarySettings((settings) => settings.notificationMode);
  const notify = hasDesktopNotifications(mode);
  const permission = useSyncExternalStore(onWindowFocus, notificationPermission);
  const [asking, setAsking] = useState(false);
  const [refused, setRefused] = useState(false);
  const canAllow = notify && permission === "default";
  const save = (change: { notify?: boolean; sound?: boolean }) => {
    // Read now, not at render: Sound can change while the browser's question is open.
    const current = getClientSettings().notificationMode;
    const notify = change.notify ?? hasDesktopNotifications(current);
    const sound = change.sound ?? hasNotificationSound(current);
    void updateClientSettings({
      notificationMode: notify
        ? sound
          ? "notifications-and-sound"
          : "notifications"
        : sound
          ? "sound"
          : "off",
    });
  };
  // Browsers let a page ask only from a click. Some refuse by throwing.
  const ask = async () => {
    setAsking(true);
    await settlePromise(() => Notification.requestPermission());
    // Rendering again also reads the new permission.
    setAsking(false);
    return notificationPermission() === "granted";
  };
  const switchPush = async (on: boolean) => {
    setRefused(false);
    if (on && !(await ask())) setRefused(true);
    else save({ notify: on });
  };
  return (
    <Section id="notifications" title={gt`Notifications`}>
      <Row label={gt`Push when something waits on you`} wraps={canAllow}>
        {canAllow ? (
          <Button size="xs-pill" variant="secondary" disabled={asking} onClick={() => void ask()}>
            <T>Allow notifications</T>
          </Button>
        ) : null}
        {permission === "unsupported" ? null : (
          <Switch
            aria-label={gt`Push when something waits on you`}
            checked={notify}
            onCheckedChange={(checked) => void switchPush(checked)}
          />
        )}
      </Row>
      <Row label={gt`Sound`}>
        <Switch
          aria-label={gt`Sound`}
          checked={hasNotificationSound(mode)}
          onCheckedChange={(checked) => save({ sound: checked })}
        />
      </Row>
      {permission === "denied" && (notify || refused) ? (
        <p role="alert" className="py-2 text-destructive">
          <T>
            Notifications are blocked in this browser. Allow them in its settings for this site.
          </T>
        </p>
      ) : null}
      {permission === "unsupported" ? (
        <p className="py-2 text-label-secondary">
          {gt`Notifications need HTTPS or the desktop app.`}
        </p>
      ) : null}
    </Section>
  );
}

type PushField = keyof HarnessPushSettings;

/** APNs and FCM for this host's phone alerts: ids and key-file paths, never the keys. */
function PhoneAlertsSection() {
  const gt = useGT();
  const push = useServerSetting((settings) => settings.harnessPush);
  const updateSettings = useUpdateEnvironmentSettings(useChosenComputerId());
  // The server takes the group whole, so one field's save sends the other four as they are.
  const save = (field: PushField) => (value: string) => {
    if (push !== null) updateSettings({ harnessPush: { ...push, [field]: value } });
  };
  return (
    <Section id="phone" title={gt`Phone alerts`}>
      <Row label={gt`Phones and computers`}>
        <PageLink to="/settings/connections" label={gt`Phones and computers`} />
      </Row>
      <TextSettingRow
        label={gt`APNs key id`}
        value={push && push.apnsKeyId}
        placeholder="ABC123DEFG"
        onSave={save("apnsKeyId")}
      />
      <TextSettingRow
        label={gt`Apple team id`}
        note={gt`From Membership details on developer.apple.com.`}
        value={push && push.apnsTeamId}
        placeholder="TEAM123456"
        onSave={save("apnsTeamId")}
      />
      <TextSettingRow
        label={gt`iOS bundle id`}
        note={gt`Leave empty for the Resolver app.`}
        value={push && push.apnsBundleId}
        placeholder="com.invoyer.harness"
        onSave={save("apnsBundleId")}
      />
      <TextSettingRow
        label={gt`APNs key file`}
        note={gt`Keep it in ~/.harness/keys: agents can't read that folder.`}
        value={push && push.apnsKeyPath}
        placeholder="/Users/you/.harness/keys/AuthKey_ABC123DEFG.p8"
        onSave={save("apnsKeyPath")}
      />
      <TextSettingRow
        label={gt`FCM service account`}
        value={push && push.fcmServiceAccountPath}
        placeholder="/Users/you/.harness/keys/firebase-service-account.json"
        onSave={save("fcmServiceAccountPath")}
      />
    </Section>
  );
}

const OWN_COMPUTER = "own";

/** The same for every computer, whichever one the page shows. */
function LiveWorkSection() {
  const gt = useGT();
  const registry = use(RegistryContext);
  const computers = useComputers();
  const labelOf = useComputerLabel();
  const { chosen, differs, later } = useLiveComputer();
  const [saving, setSaving] = useState(false);
  const known = computers.find(({ environmentId }) => environmentId === chosen?.environmentId);
  // The chosen one stays in the list while it is off, or no longer known here.
  const choices = computers.filter(
    (computer) => (computer.connected && computer.isOwn === true) || computer === known,
  );
  const byName = (all: ReadonlyArray<HarnessNamedComputer>) =>
    all.toSorted((a, b) => a.name.localeCompare(b.name));
  // It may have been renamed since it was put on the list.
  const taken = (chosen?.takesFrom ?? []).map(
    (saved) =>
      computers.find((computer) => computer.environmentId === saved.environmentId) ?? saved,
  );
  const notTaken =
    chosen == null
      ? []
      : computers.filter(
          ({ environmentId, isOwn }) => isOwn === true && !takesFrom(chosen, environmentId),
        );
  const label = (value: string) => {
    if (value === OWN_COMPUTER) return gt`The ticket's own computer`;
    const computer = computers.find(({ environmentId }) => environmentId === value);
    return computer === undefined ? (chosen?.name ?? value) : labelOf(computer);
  };
  const choose = (value: string) => {
    const computer = computers.find(({ environmentId }) => environmentId === value);
    if (value !== OWN_COMPUTER && computer === undefined) return;
    setSaving(true);
    void chooseLiveComputer(
      registry,
      computer === undefined ? null : liveComputerOf(computer, chosen ?? null),
    ).then(() => setSaving(false));
  };
  return (
    <Section id="live" title={gt`Live work`}>
      <Row label={gt`Live work runs on`} note={gt`Resolver has to run there.`} wraps>
        <Select
          value={chosen?.environmentId ?? OWN_COMPUTER}
          onValueChange={(value) => {
            if (typeof value === "string") choose(value);
          }}
        >
          <SelectTrigger
            size="sm"
            className="w-56"
            aria-label={gt`Live work runs on`}
            disabled={saving || chosen === undefined}
          >
            <SelectValue>{(value: string) => label(value)}</SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            {[
              OWN_COMPUTER,
              ...choices.map(({ environmentId }) => environmentId),
              ...(chosen && known === undefined ? [chosen.environmentId] : []),
            ].map((value) => (
              <SelectItem
                key={value}
                {...steady(`live work on ${value}`)}
                hideIndicator
                value={value}
              >
                {label(value)}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
        {taken.length === 0 ? null : (
          <div className="flex basis-full flex-wrap items-center justify-end gap-1.5 text-label-secondary">
            <span id="takes-work-from">{gt`Takes work from:`}</span>
            <ul aria-labelledby="takes-work-from" className="flex flex-wrap justify-end gap-1.5">
              {byName(taken).map((computer) => (
                <TakenFrom key={computer.environmentId} computer={computer} />
              ))}
            </ul>
          </div>
        )}
      </Row>
      {notTaken.length === 0 ? null : (
        <div className="flex min-h-10 flex-wrap items-center justify-end gap-1.5 border-b border-border py-1.5 empty:hidden">
          {byName(notTaken).map((computer) => (
            <AllowLiveWork key={computer.environmentId} computer={computer} />
          ))}
        </div>
      )}
      {later.length === 0 ? null : (
        <p className="border-b border-border py-2 text-warning">
          {gt`Not connected: ${{ computers: later.map(({ name }) => name).join(", ") }}. This is saved there at the next connection.`}
        </p>
      )}
      {differs.map(({ environmentId, name }) => (
        <div
          key={environmentId}
          className="flex min-h-10 items-center gap-3 border-b border-border py-1.5"
        >
          <p className="min-w-0 grow text-warning">
            {gt`${{ computer: name }} still has another choice.`}
          </p>
          <Button
            size="xs-pill"
            variant="secondary"
            onClick={() => shareLiveComputer(registry, environmentId)}
          >
            <T>Save there too</T>
          </Button>
        </div>
      ))}
    </Section>
  );
}

function QuitShortcutRow() {
  const gt = useGT();
  const confirmQuit = usePrimarySettings((settings) => settings.confirmQuit);
  return (
    <Row label={gt`Quit shortcut`} wraps>
      <ToggleGroup
        aria-label={gt`Quit shortcut`}
        value={[confirmQuit]}
        onValueChange={(next) => {
          const value = next[0];
          if (value === "double-click" || value === "hold" || value === "direct") {
            void updateClientSettings({ confirmQuit: value });
          }
        }}
      >
        <Toggle value="double-click">
          <T>Press twice</T>
        </Toggle>
        <Toggle value="hold">
          <T>Hold</T>
        </Toggle>
        <Toggle value="direct">
          <T>At once</T>
        </Toggle>
      </ToggleGroup>
    </Row>
  );
}

function AppearanceSection() {
  const gt = useGT();
  const { appearanceMode } = useTheme();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  return (
    <Section id="appearance" title={gt`Appearance`}>
      <Row label={gt`Theme`}>
        <ToggleGroup
          aria-label={gt`Theme`}
          value={[appearanceMode]}
          onValueChange={(next) => {
            const value = next[0];
            if (value === "light" || value === "dark" || value === "system")
              setAppearanceMode(value);
          }}
        >
          <Toggle value="light">
            <T>Light</T>
          </Toggle>
          <Toggle value="dark">
            <T>Dark</T>
          </Toggle>
          <Toggle value="system">
            <T>System</T>
          </Toggle>
        </ToggleGroup>
      </Row>
      <Row label={gt`Time format`}>
        <ToggleGroup
          aria-label={gt`Time format`}
          value={[timestampFormat]}
          onValueChange={(next) => {
            const value = next[0];
            if (value === "24-hour" || value === "12-hour") {
              void updateClientSettings({ timestampFormat: value });
            }
          }}
        >
          <Toggle value="24-hour">
            <T>24-hour</T>
          </Toggle>
          <Toggle value="12-hour">
            <T>12-hour</T>
          </Toggle>
        </ToggleGroup>
      </Row>
      {isElectron ? <QuitShortcutRow /> : null}
    </Section>
  );
}

/** T10 Settings: Claude only, Invoyer, project folders, 1Password, notifications, phone alerts, appearance. */
export function HarnessSettingsPage() {
  const gt = useGT();
  const [active, setActive] = useState<SectionId>("claude");
  // With one computer there is nothing to choose, and without a server here nowhere to keep it.
  const several = useSeveralComputers();
  const hasServer = useAtomValue(localEnvironmentIdAtom) !== null;
  const { chosen } = useLiveComputer();
  const sections = SECTIONS.filter(
    (id) => id !== "live" || (hasServer && (several || chosen != null)),
  );
  const labels: Record<SectionId, string> = {
    claude: gt`Claude`,
    invoyer: gt`Invoyer`,
    projects: gt`Projects`,
    onepassword: gt`1Password`,
    notifications: gt`Notifications`,
    phone: gt`Phone alerts`,
    live: gt`Live work`,
    appearance: gt`Appearance`,
  };
  return (
    <HarnessPage title={gt`Settings`}>
      <div className="flex gap-6">
        <nav
          aria-label={gt`Settings sections`}
          className="sticky top-0 flex w-40 shrink-0 flex-col self-start"
        >
          {sections.map((id) => (
            <a
              key={id}
              href={`#${sectionAnchor(id)}`}
              aria-current={active === id ? "true" : undefined}
              onClick={() => setActive(id)}
              className={cn(
                "flex h-6.5 shrink-0 items-center rounded-md px-2 text-harness-nav font-medium text-label-primary",
                active === id && "bg-accent-subtle text-accent-text",
              )}
            >
              {labels[id]}
            </a>
          ))}
        </nav>
        <div className="flex min-w-0 grow flex-col gap-4.5">
          <ClaudeSection />
          <InvoyerSection />
          <ProjectsSection />
          <OnePasswordSection />
          <NotificationsSection />
          <PhoneAlertsSection />
          {sections.includes("live") ? <LiveWorkSection /> : null}
          <AppearanceSection />
        </div>
      </div>
    </HarnessPage>
  );
}
