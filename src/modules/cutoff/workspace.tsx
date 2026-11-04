"use client";
import { ShieldCheck } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { PageHeader } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { type ClosingSummary, cutoffClosingsAction, seedFaeFromLedgerAction } from "./actions";
import type { ActionCode } from "./core/types";
import { AccrualsSection } from "./ui/accruals-section";
import { lastClosableMonth } from "./ui/closing-hero";
import { localizeMessage } from "./ui/localize";
import { PcaSection } from "./ui/pca-section";

type Closings = Record<ActionCode, ClosingSummary[]>;

/**
 * Page de clôture : deux blocs, « Accruals » (FAE + AAE) puis « Deferred revenue » (PCA).
 * Chaque bloc s'ouvre sur sa dernière clôture enregistrée, avec la date de clôture en évidence.
 * Premier démarrage sans aucune FAE : la dernière FAE du grand livre Pennylane est reprise.
 */
export function CutoffWorkspace({ pennylaneWritesEnabled }: { pennylaneWritesEnabled?: boolean }) {
  const t = useTranslations("cutoff");
  const [closings, setClosings] = useState<Closings | null>(null);
  const [seeding, setSeeding] = useState(false);
  const [error, setError] = useState("");
  const translate = useRef(t);
  translate.current = t;

  useEffect(() => {
    let active = true;
    (async () => {
      let found = await cutoffClosingsAction();
      if (found.FAE.length === 0 && found.AAE.length === 0) {
        setSeeding(true);
        try {
          if (await seedFaeFromLedgerAction()) found = await cutoffClosingsAction();
        } catch {
          // Pennylane absent ou lecture seule des droits : la page s'ouvre simplement vide.
        }
      }
      if (active) setClosings(found);
    })()
      .catch((e) => {
        if (active) setError(localizeMessage(translate.current, e instanceof Error ? e.message : String(e)));
      })
      .finally(() => {
        if (active) setSeeding(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const fallback = lastClosableMonth();
  return (
    <div className="space-y-6">
      <PageHeader
        title={t("page.title")}
        description={t("closing.description")}
        actions={
          pennylaneWritesEnabled === undefined ? null : pennylaneWritesEnabled ? (
            <Badge variant="danger">{t("pennylane.writes")}</Badge>
          ) : (
            <Badge variant="warning" title="PENNYLANE_READ_ONLY / PENNYLANE_DRY_RUN">
              <ShieldCheck strokeWidth={1.8} />
              {t("pennylane.readOnly")}
            </Badge>
          )
        }
      />
      {error && (
        <div role="alert" className="glass p-4 text-destructive">
          {error}
        </div>
      )}
      {closings ? (
        <>
          <AccrualsSection
            initialMonth={closings.FAE[0]?.month ?? closings.AAE[0]?.month ?? fallback}
            closings={closings}
          />
          <PcaSection initialMonth={closings.PCA[0]?.month ?? fallback} closings={closings.PCA} />
        </>
      ) : (
        !error && (
          <div className="space-y-6" aria-busy="true">
            <p className="text-sm text-muted-foreground">
              {seeding ? t("closing.seeding") : t("page.loading")}
            </p>
            <Skeleton className="h-72 w-full" />
            <Skeleton className="h-72 w-full" />
          </div>
        )
      )}
    </div>
  );
}
