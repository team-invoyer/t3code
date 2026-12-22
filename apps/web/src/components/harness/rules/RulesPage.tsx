import { usePrimaryEnvironmentId } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";

import { rulesReportQuery } from "./rulesQuery";
import { RulesView } from "./RulesView";

/** 09 Rules & gates. */
export function RulesPage() {
  const environmentId = usePrimaryEnvironmentId();
  const { data, error } = useEnvironmentQuery(
    environmentId === null ? null : rulesReportQuery({ environmentId, input: { days: 7 } }),
  );
  return <RulesView report={data} error={error} />;
}
