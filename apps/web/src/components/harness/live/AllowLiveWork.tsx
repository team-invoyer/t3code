import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { allowing, takesFrom } from "@t3tools/client-runtime/harness/live-computer";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { HarnessNamedComputer } from "@t3tools/contracts/settings";
import { parseUrl } from "@t3tools/shared/url";
import * as Atom from "effect/reactivity/Atom";
import { T, useGT, Var } from "gt-react";
import { XIcon } from "lucide-react";
import { use, useState } from "react";

import { Button } from "~/components/ui/button";
import { steady } from "~/lib/steadyPresses";
import { cn } from "~/lib/utils";
import { environmentSummaries } from "~/state/presentation";
import { localEnvironmentIdAtom } from "~/state/primaryEnvironment";

import { useComputers } from "../computers";
import { NamedText } from "../NamedText";
import { HarnessPillButton } from "../session/HarnessPillButton";
import { chooseLiveComputer, useLiveComputer } from "./liveComputer";

/** One of the owner's computers while the one for live work does not take its tickets, else null. */
export function useNotAllowed(environmentId: EnvironmentId | null): HarnessNamedComputer | null {
  const { chosen } = useLiveComputer();
  const computer = useComputers().find((entry) => entry.environmentId === environmentId);
  return chosen == null ||
    computer === undefined ||
    computer.isOwn !== true ||
    takesFrom(chosen, computer.environmentId)
    ? null
    : computer;
}

/** Puts one of the owner's computers on the list for live work, or takes it off. */
function useAllowing(computer: HarnessNamedComputer, allowed: boolean) {
  const registry = use(RegistryContext);
  const { chosen } = useLiveComputer();
  const [saving, setSaving] = useState(false);
  return {
    disabled: saving || chosen == null,
    onClick: () => {
      if (chosen == null) return;
      setSaving(true);
      void chooseLiveComputer(registry, allowing(chosen, computer, allowed)).then(() =>
        setSaving(false),
      );
    },
  };
}

/**
 * Where this app reaches a computer: null for its own one, undefined where nothing but the other
 * server's own word says which one it is.
 */
export const addressAtom = Atom.family((id: EnvironmentId) =>
  Atom.make((get): string | null | undefined => {
    if (get(localEnvironmentIdAtom) === id) return null;
    const at = get(environmentSummaries.environmentsAtom).find(
      ({ environmentId }) => environmentId === id,
    );
    if (at === undefined || at.displayUrl === "") {
      return at?.isRelayManaged === true ? id.slice(0, 8) : undefined;
    }
    return parseUrl(at.displayUrl)?.host ?? at.displayUrl;
  }).pipe(Atom.withLabel(`harness:address:${id}`)),
);

/** It names the address too: a computer gives itself its name. */
export function AllowLiveWork({
  computer,
  className,
}: {
  readonly computer: HarnessNamedComputer;
  readonly className?: string;
}) {
  const { environmentId, name } = computer;
  const address = useAtomValue(addressAtom(environmentId));
  const press = useAllowing(computer, true);
  if (address === undefined) return null;
  return (
    <HarnessPillButton
      {...steady([environmentId, name, address].join(" "))}
      {...press}
      className={cn(
        "h-auto min-h-6 max-w-full py-0.5 text-start wrap-anywhere whitespace-normal",
        className,
      )}
    >
      <span>
        <T>
          Allow live work from{" "}
          <Var>
            <bdi>
              <NamedText text={name} />
            </bdi>
            {address === null ? null : ` · ${address}`}
          </Var>
        </T>
      </span>
    </HarnessPillButton>
  );
}

/** A computer that the one for live work takes tickets from, with the way off its list. */
export function TakenFrom({ computer }: { readonly computer: HarnessNamedComputer }) {
  const gt = useGT();
  return (
    <li className="flex h-6 items-center rounded-full bg-secondary ps-2.5 pe-0.5 text-label-primary">
      {computer.name}
      <Button
        size="icon-micro"
        variant="ghost-muted"
        aria-label={gt`Don't take work from ${{ computer: computer.name }}`}
        {...useAllowing(computer, false)}
      >
        <XIcon />
      </Button>
    </li>
  );
}
