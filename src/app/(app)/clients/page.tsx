import { getTranslations } from "next-intl/server";
import { hasRole } from "@/lib/core/roles";
import { getCurrentUser } from "@/lib/server/session";
import { clientsState } from "@/modules/clients/actions";
import { ClientsWorkspace } from "@/modules/clients/workspace";

// L'amorçage (Fact_Revenue, plusieurs milliers de lignes) s'exécute dans une action de cette page.
export const maxDuration = 300;

export async function generateMetadata() {
  const t = await getTranslations("clients");
  return { title: t("metaTitle") };
}

export default async function ClientsPage() {
  const user = await getCurrentUser();
  return <ClientsWorkspace initial={await clientsState()} canEdit={hasRole(user?.role, "editor")} />;
}
