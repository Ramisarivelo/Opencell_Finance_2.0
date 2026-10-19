import { getTranslations } from "next-intl/server";
import { OverdueWorkspace } from "@/modules/overdue/workspace";

export const maxDuration = 300;

export async function generateMetadata() {
  const t = await getTranslations("shell");
  return { title: t("nav.modules.overdue.title") };
}

export default function Page() {
  return <OverdueWorkspace />;
}
