import type { HarnessAccountIdentity } from "@t3tools/contracts/harnessAccounts";
import { T, useGT } from "gt-react";
import { useState, type ReactNode } from "react";

import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { Radio, RadioGroup } from "~/components/ui/radio-group";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";

import { normalisePrefix, percent, ticketPattern } from "./accountsView";
import { useHarnessAccountsClient } from "./harnessAccountsClient";

const SETUP_COMMAND = "claude setup-token";

function Step({
  title,
  note,
  children,
}: {
  title: ReactNode;
  note?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1">
      <p className="font-semibold text-label-primary">{title}</p>
      {children}
      {note ? <p className="text-label-secondary">{note}</p> : null}
    </div>
  );
}

/** Email or organization id the account signs in as; BRC uses it to recognise Chrome's login. */
export function IdentityFields(props: {
  readonly email: string;
  readonly organizationId: string;
  readonly onEmail: (value: string) => void;
  readonly onOrganizationId: (value: string) => void;
}) {
  const gt = useGT();
  return (
    <div className="flex gap-2">
      <Input
        size="compact"
        className="grow"
        type="email"
        aria-label={gt`Signs in as (email)`}
        placeholder={gt`Signs in as (email)`}
        value={props.email}
        onChange={(event) => props.onEmail(event.target.value)}
      />
      <Input
        size="compact"
        font="mono"
        className="w-40 shrink-0"
        aria-label={gt`Organization ID`}
        placeholder={gt`Organization ID`}
        value={props.organizationId}
        onChange={(event) => props.onOrganizationId(event.target.value)}
      />
    </div>
  );
}

export function identityFrom(email: string, organizationId: string): HarnessAccountIdentity | null {
  const cleanEmail = email.trim();
  const cleanOrganization = organizationId.trim();
  return cleanEmail === "" && cleanOrganization === ""
    ? null
    : { email: cleanEmail || null, organizationId: cleanOrganization || null };
}

/** 05b: name, setup-token, what it runs. The token goes to the server once and is then dropped. */
export function AddAccountDialog(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly switchAt: number;
}) {
  const gt = useGT();
  const client = useHarnessAccountsClient();
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const [label, setLabel] = useState("");
  const [token, setToken] = useState("");
  const [runs, setRuns] = useState<"any" | "tickets">("any");
  const [prefix, setPrefix] = useState("BRC");
  const [email, setEmail] = useState("");
  const [organizationId, setOrganizationId] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reservedFor = runs === "tickets" ? normalisePrefix(prefix) : null;
  const canSave =
    !saving && label.trim() !== "" && token.trim() !== "" && (runs === "any" || reservedFor !== "");

  const reset = () => {
    setLabel("");
    setToken("");
    setRuns("any");
    setPrefix("BRC");
    setEmail("");
    setOrganizationId("");
    setError(null);
  };

  const close = (open: boolean) => {
    if (!open) reset();
    props.onOpenChange(open);
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    // Promise callbacks, not try/finally: React Compiler skips components with `finally`.
    await client
      .add({
        label: label.trim(),
        reservedFor,
        token,
        identity: identityFrom(email, organizationId),
      })
      .then(
        () => close(false),
        (cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause)),
      );
    setSaving(false);
  };

  return (
    <Dialog open={props.open} onOpenChange={close}>
      <DialogPopup className="sm:max-w-125">
        <DialogHeader>
          <DialogTitle>
            <T>Add a Claude account</T>
          </DialogTitle>
          <DialogDescription>
            <T>Token stays in your macOS Keychain, never shown or copied.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-3 text-xs">
            <Step title={gt`1 · Name`} note={gt`Short, shown on every session it runs.`}>
              <Input
                size="compact"
                aria-label={gt`Name`}
                placeholder={gt`Night`}
                value={label}
                onChange={(event) => setLabel(event.target.value)}
              />
            </Step>
            <Step
              title={gt`2 · Sign-in token`}
              note={gt`Shares your one ~/.claude: settings, hooks, memory.`}
            >
              <div className="flex flex-col rounded-lg border border-border bg-muted">
                <div className="flex items-center gap-2.5 border-b border-border px-2.5 py-2">
                  <div className="flex grow flex-col gap-0.5">
                    <T>
                      <p className="text-label-primary">
                        Signed in as that account, run in your terminal
                      </p>
                    </T>
                    <code className="font-mono text-label-primary">{SETUP_COMMAND}</code>
                  </div>
                  <Button
                    size="xs-pill"
                    variant="outline"
                    onClick={() => copyToClipboard(SETUP_COMMAND, undefined)}
                  >
                    {isCopied ? <T>Copied</T> : <T>Copy command</T>}
                  </Button>
                </div>
                <label className="flex flex-col gap-1 px-2.5 py-2">
                  <span className="text-label-secondary">
                    <T>Paste the OAuth token it prints</T>
                  </span>
                  <Input
                    size="compact"
                    font="mono"
                    type="password"
                    autoComplete="off"
                    spellCheck={false}
                    placeholder="sk-ant-oat01-…"
                    value={token}
                    onChange={(event) => setToken(event.target.value)}
                  />
                </label>
              </div>
            </Step>
            <Step title={gt`3 · What it runs`}>
              <RadioGroup
                value={runs}
                onValueChange={(value) => setRuns(value === "tickets" ? "tickets" : "any")}
              >
                <label className="flex h-8 items-center gap-2 rounded-lg border border-border px-2.5 has-data-checked:border-primary has-data-checked:bg-primary/6">
                  <Radio value="any" />
                  <span className="grow text-label-primary">
                    <T>Any work, when it has the most headroom</T>
                  </span>
                </label>
                <div className="flex flex-col gap-2 rounded-lg border border-border px-2.5 py-1.5 has-data-checked:border-primary has-data-checked:bg-primary/6">
                  <label className="flex h-5 items-center gap-2">
                    <Radio value="tickets" />
                    <span className="grow text-label-primary">
                      <T>Only these tickets</T>
                    </span>
                    <span className="rounded-sm bg-secondary px-1.5 font-mono text-2xs/4 text-label-secondary">
                      {ticketPattern(reservedFor || "BRC")}
                    </span>
                  </label>
                  {runs === "tickets" ? (
                    <div className="flex flex-col gap-1.5 pb-1">
                      <Input
                        size="compact"
                        font="mono"
                        aria-label={gt`Ticket prefix`}
                        value={prefix}
                        onChange={(event) => setPrefix(event.target.value)}
                      />
                      <IdentityFields
                        email={email}
                        organizationId={organizationId}
                        onEmail={setEmail}
                        onOrganizationId={setOrganizationId}
                      />
                      <T>
                        <p className="text-label-secondary">
                          When Chrome is signed in as this account, its sessions count as this
                          account too.
                        </p>
                      </T>
                    </div>
                  ) : null}
                </div>
              </RadioGroup>
            </Step>
            <div className="flex items-baseline gap-2">
              <p className="font-semibold text-label-primary">
                <T>4 · Moves work at</T>
              </p>
              <p className="grow text-label-secondary">
                <T>of 5 h window</T>
              </p>
              <span className="font-mono text-label-primary">{percent(props.switchAt)}%</span>
            </div>
            {error ? (
              <p role="alert" className="text-destructive">
                {error}
              </p>
            ) : null}
          </div>
        </DialogPanel>
        <DialogFooter className="items-center">
          <p className="min-w-0 grow basis-0 text-xs text-label-secondary">
            <T>Waits for a valid token · saved to Keychain</T>
          </p>
          <Button size="xs-pill" variant="outline" onClick={() => close(false)}>
            <T>Cancel</T>
          </Button>
          <Button size="xs-pill" disabled={!canSave} onClick={() => void save()}>
            <T>Add account</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
