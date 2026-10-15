import { desc } from "drizzle-orm";
import { FactRevenueRefreshButton } from "@/components/shared/fact-revenue-refresh-button";
import { KpiCard } from "@/components/shell/kpi-card";
import { PageHeader, SectionTitle } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { frDate, frNumber } from "@/lib/core/format";
import { getDb } from "@/lib/db";
import { factRevenueSnapshot } from "@/lib/db/schema";
import { pennylaneStatus } from "@/lib/integrations/pennylane/client";
import { microsoftConfig, powerBiConfig, sharePointConfig } from "@/lib/server/env";

export const metadata = { title: "Sources de données" };

function Status({ ok, label }: { ok: boolean; label?: string }) {
  return <Badge variant={ok ? "success" : "warning"}>{label ?? (ok ? "Configuré" : "Non configuré")}</Badge>;
}

export default async function DataSourcesPage() {
  const db = await getDb();
  const [snapshot] = await db
    .select()
    .from(factRevenueSnapshot)
    .orderBy(desc(factRevenueSnapshot.fetchedAt))
    .limit(1);
  const microsoft = microsoftConfig();
  let powerBi: ReturnType<typeof powerBiConfig> = null;
  let powerBiError: string | null = null;
  try {
    powerBi = powerBiConfig();
  } catch (error) {
    powerBiError = (error as Error).message;
  }
  const pennylane = pennylaneStatus();
  const sharePoint = sharePointConfig();

  return (
    <>
      <PageHeader
        title="Sources de données"
        description="Factures réelles Fact_Revenue (Power BI) et état des connexions externes."
        actions={powerBi ? <FactRevenueRefreshButton variant="default" /> : undefined}
      />

      <div className="mb-8 grid gap-[18px] sm:grid-cols-2 lg:grid-cols-4">
        <KpiCard
          label="Lignes de factures"
          value={snapshot ? frNumber(snapshot.rowCount, 0) : "—"}
          context={snapshot ? "TransType = Invoice" : "Aucune extraction"}
        />
        <KpiCard
          label="Dernière facture"
          value={frDate(snapshot?.latestInvoiceDate)}
          context="Date de facture la plus récente"
        />
        <KpiCard
          label="Extraction"
          value={snapshot ? frDate(snapshot.fetchedAt.toISOString().slice(0, 10)) : "—"}
          context={snapshot ? `par ${snapshot.fetchedBy}` : "Actualiser pour charger"}
        />
        <KpiCard
          label="Jeu de données"
          value={snapshot ? snapshot.datasetId.slice(0, 8) : "—"}
          context="Modèle sémantique Opencell"
        />
      </div>

      <SectionTitle className="mb-3">Connexions</SectionTitle>
      <div className="glass divide-y divide-line">
        <Row
          title="Microsoft Entra ID"
          detail="Connexion des utilisateurs et accès applicatif Power BI / SharePoint (TENANT_ID, CLIENT_ID, CLIENT_SECRET)."
          status={<Status ok={!!microsoft} />}
        />
        <Row
          title="Power BI"
          detail={
            powerBiError ??
            (powerBi
              ? `Espace de travail ${powerBi.workspaceId}${powerBi.datasetId ? `, jeu ${powerBi.datasetId}` : ", jeu découvert automatiquement"}.`
              : "Requêtes DAX sur Fact_Revenue (factures, délais de paiement).")
          }
          status={<Status ok={!!powerBi} />}
        />
        <Row
          title="Pennylane"
          detail={`Environnement ${pennylane.environment} · ${pennylane.readOnly ? "lecture seule" : "écriture autorisée"} · ${pennylane.dryRun ? "simulation" : "publication réelle"}.`}
          status={
            <Status
              ok={pennylane.configured}
              label={
                pennylane.configured
                  ? pennylane.writesEnabled
                    ? "Écriture active"
                    : "Lecture seule"
                  : undefined
              }
            />
          }
        />
        <Row
          title="SharePoint (factures en retard)"
          detail={
            sharePoint.sourceUrl ?? "Classeur source découvert depuis les sources du jeu de données Power BI."
          }
          status={<Status ok={!!microsoft} label={microsoft ? "Via Entra" : undefined} />}
        />
      </div>
    </>
  );
}

function Row({ title, detail, status }: { title: string; detail: string; status: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 px-[22px] py-4">
      <div className="min-w-0">
        <div className="font-medium text-ink">{title}</div>
        <div className="text-[13px] text-muted-foreground">{detail}</div>
      </div>
      {status}
    </div>
  );
}
