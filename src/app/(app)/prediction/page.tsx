import { getTranslations } from "next-intl/server";
import { ComingSoon } from "@/components/shell/coming-soon";

export async function generateMetadata() {
  const t = await getTranslations("shell");
  return { title: t("nav.modules.prediction.title") };
}

export default async function Page() {
  const t = await getTranslations("shell");
  return (
    <ComingSoon title={t("nav.modules.prediction.title")} summary={t("nav.modules.prediction.summary")} />
  );
}
