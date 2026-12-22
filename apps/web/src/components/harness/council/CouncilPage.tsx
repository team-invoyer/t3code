import { usePrimaryEnvironmentId } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";

import { councilReviewsQuery } from "./councilQuery";
import { CouncilView } from "./CouncilView";

export function CouncilPage() {
  const environmentId = usePrimaryEnvironmentId();
  const { data, error } = useEnvironmentQuery(
    environmentId === null ? null : councilReviewsQuery({ environmentId, input: {} }),
  );
  return <CouncilView reviews={data} error={error} />;
}
