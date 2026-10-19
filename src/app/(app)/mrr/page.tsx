import { getTranslations } from "next-intl/server";
import { MrrWorkspace } from "@/modules/mrr/workspace";

export async function generateMetadata() {
  const t = await getTranslations("shell");
  return { title: t("nav.modules.mrr.title") };
}

/** `?v=<id de version>` rouvre directement une version (lien partageable, rechargement). */
export default async function Page({ searchParams }: { searchParams: Promise<{ v?: string | string[] }> }) {
  const { v } = await searchParams;
  const id = Array.isArray(v) ? v[0] : v;
  return <MrrWorkspace initialVersionId={id && /^[0-9a-f-]{36}$/i.test(id) ? id : null} />;
}
