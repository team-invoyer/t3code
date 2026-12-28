import type { HarnessAccountView } from "@t3tools/contracts/harnessAccounts";
import { T, useGT } from "gt-react";
import { useState } from "react";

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

import { identityFrom, IdentityFields } from "./AddAccountDialog";
import { useHarnessAccountsClient } from "./harnessAccountsClient";

function IdentityForm({ account, onClose }: { account: HarnessAccountView; onClose: () => void }) {
  const client = useHarnessAccountsClient();
  const [email, setEmail] = useState(account.identity?.email ?? "");
  const [organizationId, setOrganizationId] = useState(account.identity?.organizationId ?? "");
  const [error, setError] = useState<string | null>(null);
  const { setIdentity } = client;
  const save = async () => {
    if (setIdentity === null) return;
    setError(null);
    try {
      await setIdentity(account.id, identityFrom(email, organizationId));
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };
  return (
    <>
      <DialogPanel>
        <div className="flex flex-col gap-2 text-xs">
          <IdentityFields
            email={email}
            organizationId={organizationId}
            onEmail={setEmail}
            onOrganizationId={setOrganizationId}
          />
          {error ? (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          ) : null}
        </div>
      </DialogPanel>
      <DialogFooter>
        <Button size="xs-pill" variant="outline" onClick={onClose}>
          <T>Cancel</T>
        </Button>
        <Button size="xs-pill" onClick={() => void save()}>
          <T>Save</T>
        </Button>
      </DialogFooter>
    </>
  );
}

/** Who a token account signs in as, so a Chrome login as the same account is recognised. */
export function IdentityDialog(props: {
  readonly account: HarnessAccountView | null;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  return (
    <Dialog open={props.account !== null} onOpenChange={(open) => !open && props.onClose()}>
      <DialogPopup className="sm:max-w-110">
        <DialogHeader>
          <DialogTitle>{gt`${{ account: props.account?.label ?? "" }} signs in as`}</DialogTitle>
          <DialogDescription>
            <T>The claude.ai email or organization of this account.</T>
          </DialogDescription>
        </DialogHeader>
        {props.account ? (
          <IdentityForm key={props.account.id} account={props.account} onClose={props.onClose} />
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}
