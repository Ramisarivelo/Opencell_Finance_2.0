import { Hourglass } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { PageHeader } from "./page-header";

export async function ComingSoon({ title, summary }: { title: string; summary: string }) {
  const t = await getTranslations("shell");
  return (
    <>
      <PageHeader title={title} description={summary} />
      <div className="glass flex flex-col items-center justify-center gap-3 px-6 py-16 text-center">
        <Hourglass className="size-5 text-muted-foreground" strokeWidth={1.8} />
        <div className="font-heading text-base font-semibold text-ink">{t("comingSoon.title")}</div>
        <p className="max-w-md text-sm text-muted-foreground">{t("comingSoon.body")}</p>
      </div>
    </>
  );
}
