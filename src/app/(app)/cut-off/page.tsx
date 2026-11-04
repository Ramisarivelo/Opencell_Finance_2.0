import { CutoffWorkspace } from "@/modules/cutoff/workspace";
export const maxDuration = 300;

import { getTranslations } from "next-intl/server";
import { pennylaneStatus } from "@/lib/integrations/pennylane/client";

export async function generateMetadata() {
  const t = await getTranslations("shell");
  return { title: t("nav.modules.cutoff.title") };
}

export default function Page() {
  return <CutoffWorkspace pennylaneWritesEnabled={pennylaneStatus().writesEnabled} />;
}
