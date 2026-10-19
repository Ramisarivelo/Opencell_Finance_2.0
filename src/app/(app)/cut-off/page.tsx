import { CutoffWorkspace } from "@/modules/cutoff/workspace";
export const maxDuration = 300;

import { getTranslations } from "next-intl/server";

export async function generateMetadata() {
  const t = await getTranslations("shell");
  return { title: t("nav.modules.cutoff.title") };
}

export default function Page() {
  return <CutoffWorkspace />;
}
