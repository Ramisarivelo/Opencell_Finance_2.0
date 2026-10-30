import { getTranslations } from "next-intl/server";
import { monthOf, todayParis } from "@/lib/core/dates";
import { hasRole } from "@/lib/core/roles";
import { getCurrentUser } from "@/lib/server/session";
import { ClientCalculationWorkspace } from "@/modules/payment-prediction/ui/calculation-workspace";
export const dynamic = "force-dynamic";
export async function generateMetadata() {
  const t = await getTranslations("shell");
  return { title: t("nav.modules.prediction.title") };
}
export default async function Page() {
  const user = await getCurrentUser();
  return (
    <ClientCalculationWorkspace
      canCalculate={hasRole(user?.role, "editor")}
      initialMonth={monthOf(todayParis())}
    />
  );
}
