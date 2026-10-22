import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { PageHeader } from "@/components/shell/page-header";
import { hasRole } from "@/lib/core/roles";
import { getCurrentUser } from "@/lib/server/session";
import { accessState } from "@/modules/admin/actions";
import { AccessManager } from "@/modules/admin/ui/access-manager";

export async function generateMetadata() {
  const t = await getTranslations("access");
  return { title: t("metaTitle") };
}

export default async function AccessPage() {
  const user = await getCurrentUser();
  if (!hasRole(user?.role, "admin")) redirect("/");
  const t = await getTranslations("access");
  return (
    <>
      <PageHeader title={t("metaTitle")} description={t("description")} />
      <AccessManager initial={await accessState()} />
    </>
  );
}
