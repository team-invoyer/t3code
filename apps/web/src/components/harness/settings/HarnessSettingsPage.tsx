import { useAtomValue } from "@effect/atom-react";
import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import { Link } from "@tanstack/react-router";
import type { HarnessPushSettings, QuitConfirmationMode } from "@t3tools/contracts/settings";
import { T, useGT, useMessages } from "gt-react";
import { useState, useSyncExternalStore, type ReactNode } from "react";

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
  useUpdatePrimarySettings,
} from "~/hooks/useSettings";
import { setAppearanceMode, useTheme } from "~/hooks/useTheme";
import { cn, isMacPlatform } from "~/lib/utils";
import { hasMcpFailuresAtom } from "~/state/presentation";
import { hasDesktopNotifications, hasNotificationSound } from "~/threadNotifications";
import { formatUpcomingTimestamp } from "~/timestampFormat";

import { useHarnessAccountsClient, type HarnessDataState } from "../accounts/harnessAccountsClient";
import { HarnessPage } from "../accounts/HarnessParts";
import { HarnessDot } from "../shell/HarnessSidebar";
import { useHarnessSettingsClient, type ClaudeModelChoice } from "./harnessSettingsClient";

const SECTIONS = [
  "claude",
  "invoyer",
  "projects",
  "onepassword",
  "notifications",
  "phone",
  "appearance",
] as const;
type SectionId = (typeof SECTIONS)[number];

const sectionAnchor = (id: SectionId) => `harness-settings-${id}`;

function Section(props: {
  readonly id: SectionId;
  readonly title: string;
  readonly note?: string;
  readonly children: ReactNode;
}) {
  return (
    <section id={sectionAnchor(props.id)} className="flex scroll-mt-5 flex-col gap-2">
      <div className="flex items-center gap-2">
        <h2 className="shrink-0 text-harness-nav font-semibold text-label-primary">
          {props.title}
        </h2>
        {props.note ? <p className="text-label-secondary">{props.note}</p> : null}
      </div>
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
      <div className={cn("flex min-w-0 grow items-center gap-2", props.wraps && "basis-64")}>
        <p className="shrink-0 text-harness-nav font-medium text-label-primary">{props.label}</p>
        {props.note ? <p className="min-w-0 truncate text-label-secondary">{props.note}</p> : null}
      </div>
      {props.children}
    </div>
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
  const accounts = useHarnessAccountsClient().accounts;
  const mcpFailed = useAtomValue(hasMcpFailuresAtom);
  const names =
    accounts.kind === "ready" ? accounts.value.accounts.map((account) => account.label) : [];
  return (
    <Section
      id="claude"
      title={gt`Claude`}
      note={gt`Every session runs on Claude Code. No other provider is offered here.`}
    >
      <Row
        label={gt`Accounts`}
        note={
          names.length > 0
            ? gt`${{ names: names.join(", ") }}. A session moves to another account when its 5 h window runs out.`
            : gt`A session moves to another account when its 5 h window runs out.`
        }
      >
        <Link to="/accounts" className="shrink-0 text-accent-text hover:underline">
          <T>Accounts & usage →</T>
        </Link>
      </Row>
      <Row label={gt`Session model`} note={gt`Ticket sessions and night runs start on this model.`}>
        <NotServed state={client.claudeModel}>
          {(choice) => <ClaudeModelSelect choice={choice} onChange={client.setClaudeModel} />}
        </NotServed>
      </Row>
      <Row
        label={gt`MCP servers`}
        note={gt`See which MCP servers failed, and turn off or remove one.`}
      >
        <span className="flex shrink-0 items-center gap-2" data-harness-mcp-servers="">
          {mcpFailed ? <HarnessDot tone="warning" /> : null}
          <Link to="/settings/tools" className="text-accent-text hover:underline">
            <T>MCP servers →</T>
          </Link>
        </span>
      </Row>
    </Section>
  );
}

function InvoyerSection() {
  const gt = useGT();
  const client = useHarnessSettingsClient();
  const [replacing, setReplacing] = useState(false);
  return (
    <Section
      id="invoyer"
      title={gt`Invoyer`}
      note={gt`Tickets, stages, flowcharts and time entries come from invoyer.cloud.`}
    >
      <Row label={gt`API token`} note={gt`Kept in this Mac's Keychain. It is not shown again.`}>
        <NotServed state={client.invoyer}>
          {(invoyer) => (
            <>
              <span className="font-mono text-label-secondary">
                {invoyer.connected ? "••••••••••••" : gt`none`}
              </span>
              <Button size="xs-pill" variant="secondary" onClick={() => setReplacing(true)}>
                {invoyer.connected ? <T>Replace</T> : <T>Add</T>}
              </Button>
            </>
          )}
        </NotServed>
      </Row>
      {replacing ? (
        <SecretReplace
          label={gt`Invoyer API token`}
          placeholder={gt`Paste the new token`}
          onSave={client.replaceInvoyerToken}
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
      <Row
        label={gt`Writes to Invoyer`}
        note={gt`Comments, stages, flowcharts and time entries wait for your click. This cannot be switched off.`}
      >
        <span className="shrink-0 text-label-secondary">
          <T>Always ask</T>
        </span>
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
    <Section
      id="projects"
      title={gt`Projects`}
      note={gt`Each Invoyer project works in one folder: an existing one you pick in Projects, or a new one made in the root folder.`}
    >
      <Row
        label={gt`Projects root folder`}
        note={gt`New project folders are created here. Changing it does not move existing folders.`}
      >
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
      <Row
        label={gt`Folder names`}
        note={gt`The Invoyer project name in lowercase kebab-case. A taken name gets -2, -3.`}
      >
        <span className="shrink-0 text-label-secondary">
          <T>Garden booking → garden-booking</T>
        </span>
      </Row>
    </Section>
  );
}

/** A server setting shown as text, edited in place. */
function TextSettingRow(props: {
  readonly label: string;
  readonly note: string;
  readonly value: string;
  readonly placeholder: string;
  readonly onSave: (value: string) => void;
}) {
  const gt = useGT();
  const [editing, setEditing] = useState<string | null>(null);
  return (
    <Row label={props.label} note={props.note}>
      {editing === null ? (
        <>
          <span className="font-mono text-label-secondary">
            {props.value === "" ? gt`not set` : props.value}
          </span>
          <Button size="xs-pill" variant="secondary" onClick={() => setEditing(props.value)}>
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
  const opPath = usePrimarySettings((settings) => settings.harnessOpPath);
  const vaultId = usePrimarySettings((settings) => settings.harnessVaultId);
  const updateSettings = useUpdatePrimarySettings();
  return (
    <Section
      id="onepassword"
      title={gt`1Password`}
      note={gt`Test sign-ins are filled from 1Password after Touch ID. Values never reach Claude.`}
    >
      <Row
        label={gt`Vault access`}
        note={gt`Unlocked for a day after Touch ID, kept in memory only.`}
      >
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
        note={gt`Full path to op.`}
        value={opPath}
        placeholder="/opt/homebrew/bin/op"
        onSave={(value) => updateSettings({ harnessOpPath: value })}
      />
      <TextSettingRow
        label={gt`Vault id`}
        note={gt`The Harness vault's id from op vault list.`}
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
    <Section
      id="notifications"
      title={gt`Notifications`}
      note={gt`One push per wait, never one per question.`}
    >
      <Row
        label={gt`Push when something waits on you`}
        note={gt`Parked question batches, testing steps, PR review, merge and deploy OKs.`}
        wraps={canAllow}
      >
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
      <Row label={gt`Sound`} note={gt`Play a sound with each push on this Mac.`}>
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
          {gt`Notifications need a supported browser over HTTPS, or the desktop app. Sound only is still available.`}
        </p>
      ) : null}
    </Section>
  );
}

type PushField = keyof HarnessPushSettings;

/** APNs and FCM for this host's phone alerts: ids and key-file paths, never the keys. */
function PhoneAlertsSection() {
  const gt = useGT();
  const push = usePrimarySettings((settings) => settings.harnessPush);
  const updateSettings = useUpdatePrimarySettings();
  // The server takes the group whole, so one field's save sends the other four as they are.
  const save = (field: PushField) => (value: string) =>
    updateSettings({ harnessPush: { ...push, [field]: value } });
  return (
    <Section
      id="phone"
      title={gt`Phone alerts`}
      note={gt`This Mac sends alerts to your phones itself. Empty fields fall back to the HARNESS_APNS_* and HARNESS_FCM_* environment.`}
    >
      <Row
        label={gt`Phones and computers`}
        note={gt`Pair a phone or another computer with this Mac, and see what is connected.`}
      >
        <Link to="/settings/connections" className="shrink-0 text-accent-text hover:underline">
          <T>Environments →</T>
        </Link>
      </Row>
      <TextSettingRow
        label={gt`APNs key id`}
        note={gt`The 10-character id of the APNs key.`}
        value={push.apnsKeyId}
        placeholder="ABC123DEFG"
        onSave={save("apnsKeyId")}
      />
      <TextSettingRow
        label={gt`Apple team id`}
        note={gt`From Membership details on developer.apple.com.`}
        value={push.apnsTeamId}
        placeholder="TEAM123456"
        onSave={save("apnsTeamId")}
      />
      <TextSettingRow
        label={gt`iOS bundle id`}
        note={gt`The Resolver app's bundle id.`}
        value={push.apnsBundleId}
        placeholder="com.example.harness"
        onSave={save("apnsBundleId")}
      />
      <TextSettingRow
        label={gt`APNs key file`}
        note={gt`Full path to the AuthKey .p8 file.`}
        value={push.apnsKeyPath}
        placeholder="/Users/you/.harness/keys/AuthKey_ABC123DEFG.p8"
        onSave={save("apnsKeyPath")}
      />
      <TextSettingRow
        label={gt`FCM service account`}
        note={gt`Full path to the Firebase service-account JSON file.`}
        value={push.fcmServiceAccountPath}
        placeholder="/Users/you/.harness/keys/firebase-service-account.json"
        onSave={save("fcmServiceAccountPath")}
      />
    </Section>
  );
}

function QuitShortcutRow() {
  const gt = useGT();
  const confirmQuit = usePrimarySettings((settings) => settings.confirmQuit);
  const shortcut = isMacPlatform(navigator.platform) ? "⌘Q" : "Ctrl+Q";
  const notes: Record<QuitConfirmationMode, string> = {
    "double-click": gt`Press ${{ shortcut }} twice, quickly, to quit.`,
    hold: gt`Hold ${{ shortcut }} for about a second to quit.`,
    direct: gt`One press of ${{ shortcut }} quits.`,
  };
  return (
    <Row label={gt`Quit shortcut`} note={notes[confirmQuit]} wraps>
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
      <Row label={gt`Theme`} note={gt`System follows macOS.`}>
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
  const labels: Record<SectionId, string> = {
    claude: gt`Claude`,
    invoyer: gt`Invoyer`,
    projects: gt`Projects`,
    onepassword: gt`1Password`,
    notifications: gt`Notifications`,
    phone: gt`Phone alerts`,
    appearance: gt`Appearance`,
  };
  return (
    <HarnessPage title={gt`Settings`} subtitle={gt`This Mac`}>
      <div className="flex gap-6">
        <nav
          aria-label={gt`Settings sections`}
          className="sticky top-0 flex w-40 shrink-0 flex-col self-start"
        >
          {SECTIONS.map((id) => (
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
          <AppearanceSection />
        </div>
      </div>
    </HarnessPage>
  );
}
