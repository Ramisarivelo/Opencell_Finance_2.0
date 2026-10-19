import { getTranslations } from "next-intl/server";
import { BillingWorkspace } from "@/modules/billing/workspace";

export async function generateMetadata() {
  const t = await getTranslations("shell");
  return { title: t("nav.modules.billing.title") };
}

export default function Page() {
  return <BillingWorkspace />;
}
