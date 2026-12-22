import { T, useGT } from "gt-react";

import { SidebarInset } from "~/components/ui/sidebar";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";

import { askedQuestionsQuery } from "../session/askedQuestionsQuery";
import { HarnessContentCard } from "../shell/HarnessContentCard";
import { HarnessTopBar } from "../shell/HarnessTopBar";
import { SmokeRunsView } from "./SmokeRunsView";

export function SmokeRunsPage() {
  const gt = useGT();
  const environmentId = usePrimaryEnvironmentId();
  const questions = useEnvironmentQuery(
    environmentId === null
      ? null
      : askedQuestionsQuery({ environmentId, input: { contains: "smoke-" } }),
  );
  return (
    <SidebarInset className="h-dvh">
      <div className="flex min-h-0 grow flex-col gap-2.5 p-2.5">
        <HarnessTopBar
          title={gt`Testing runs`}
          subtitle={gt`Every step you were asked, and what you answered`}
        />
        <HarnessContentCard>
          {environmentId === null ? (
            <p className="m-auto text-xs text-label-secondary">
              <T>Loading the testing runs…</T>
            </p>
          ) : (
            <SmokeRunsView
              environmentId={environmentId}
              list={questions.data}
              error={questions.error}
            />
          )}
        </HarnessContentCard>
      </div>
    </SidebarInset>
  );
}
