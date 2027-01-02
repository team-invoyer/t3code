import { useAtomValue } from "@effect/atom-react";
import { newEnvironments } from "@t3tools/client-runtime/harness/computers";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Equal from "effect/Equal";
import * as Atom from "effect/reactivity/Atom";
import { T, useGT, Var } from "gt-react";

import { Button } from "~/components/ui/button";
import { toastManager } from "~/components/ui/toast";
import { environmentCatalog } from "~/connection/catalog";
import { steady } from "~/lib/steadyPresses";
import { environmentSummaries } from "~/state/presentation";
import { useAtomCommand } from "~/state/use-atom-command";

import { NamedText } from "../NamedText";
import { addressAtom } from "./AllowLiveWork";

const newEnvironmentsAtom = Atom.make((get) =>
  newEnvironments(get(environmentSummaries.environmentsAtom)),
).pipe(Atom.withEquality(Equal.equals), Atom.withLabel("harness:new-computers"));

/** The owner's word that a paired computer is theirs: until then it gets no tickets and no token. */
export function ConfirmComputer({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const confirm = useAtomCommand(environmentCatalog.confirm, "environment confirm");
  // Nothing but its own word says which one it is.
  if (useAtomValue(addressAtom(environmentId)) === undefined) return null;
  return (
    <Button
      {...steady(`confirm ${environmentId}`)}
      size="xs-pill"
      variant="secondary"
      onClick={() =>
        void confirm(environmentId).then((result) => {
          if (result._tag === "Failure") {
            toastManager.add({ type: "error", title: gt`Setting not saved` });
          }
        })
      }
    >
      <T context="confirms that a paired computer belongs to the user">This is mine</T>
    </Button>
  );
}

/** It names the address too: a computer gives itself its name. */
function NewComputer({
  environmentId,
  name,
}: {
  readonly environmentId: EnvironmentId;
  readonly name: string;
}) {
  const address = useAtomValue(addressAtom(environmentId));
  if (address == null) return null;
  return (
    <li className="flex flex-wrap items-center justify-between gap-1.5">
      <span className="min-w-0 wrap-anywhere">
        <T>
          New computer:{" "}
          <Var name="computer">
            <bdi>
              <NamedText text={name} />
            </bdi>
          </Var>
        </T>
        <span className="block text-label-secondary">{address}</span>
      </span>
      <ConfirmComputer environmentId={environmentId} />
    </li>
  );
}

/** The paired computers that wait for the owner's word, for as long as there are any. */
export function NewComputers() {
  const environments = useAtomValue(newEnvironmentsAtom);
  if (environments.length === 0) return null;
  return (
    <ul className="mb-1 flex flex-col gap-2 rounded-harness-card border border-border bg-card px-2.5 py-2 text-xs">
      {environments.map(({ environmentId, environmentLabel }) => (
        <NewComputer key={environmentId} environmentId={environmentId} name={environmentLabel} />
      ))}
    </ul>
  );
}
