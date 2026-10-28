import { getTranslations } from "next-intl/server";
import { ComingSoon } from "@/components/shell/coming-soon";
import { getCurrentUser } from "@/lib/server/session";
import { predictionWorkspaceEnabled, workspaceAccess } from "@/modules/payment-prediction/ui/access";
import { PredictionWorkspace } from "@/modules/payment-prediction/ui/workspace";
export const dynamic = "force-dynamic";
export async function generateMetadata() {
  const t = await getTranslations("shell");
  return { title: t("nav.modules.prediction.title") };
}
export default async function Page({
  searchParams,
}: {
  searchParams?: Promise<{ runId?: string | string[] }>;
}) {
  const t = await getTranslations("shell");
  if (!predictionWorkspaceEnabled())
    return (
      <ComingSoon title={t("nav.modules.prediction.title")} summary={t("nav.modules.prediction.summary")} />
    );
  const user = await getCurrentUser();
  const query = await searchParams;
  return (
    <PredictionWorkspace
      access={workspaceAccess(user?.role ?? null)}
      initialRunId={typeof query?.runId === "string" ? query.runId : undefined}
    />
  );
}
