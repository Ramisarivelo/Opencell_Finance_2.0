import { Hourglass } from "lucide-react";
import { PageHeader } from "./page-header";

export function ComingSoon({ title, summary }: { title: string; summary: string }) {
  return (
    <>
      <PageHeader title={title} description={summary} />
      <div className="glass flex flex-col items-center justify-center gap-3 px-6 py-16 text-center">
        <Hourglass className="size-5 text-muted-foreground" strokeWidth={1.8} />
        <div className="font-heading text-base font-semibold text-ink">Module en préparation</div>
        <p className="max-w-md text-sm text-muted-foreground">
          Ce module sera disponible dans une prochaine version. Les travaux statistiques correspondants sont
          conservés dans le dossier d'analyses.
        </p>
      </div>
    </>
  );
}
