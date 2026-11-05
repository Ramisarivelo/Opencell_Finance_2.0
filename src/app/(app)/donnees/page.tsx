import { getLocale, getTranslations } from "next-intl/server";
import { FactRevenueRefreshButton } from "@/components/shared/fact-revenue-refresh-button";
import { PageHeader, SectionTitle } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { getFormat } from "@/i18n/get-format";
import { getDb } from "@/lib/db";
import { pennylaneStatus } from "@/lib/integrations/pennylane/client";
import { loadFactRevenueSnapshotInfo } from "@/lib/integrations/powerbi/fact-revenue";
import { microsoftConfig, powerBiConfig } from "@/lib/server/env";
import { PowerBiTableExport } from "@/modules/donnees/ui/powerbi-table-export";

export async function generateMetadata() {
  const t = await getTranslations("shell");
  return { title: t("data.title") };
}

function Status({ ok, label, t }: { ok: boolean; label?: string; t: (key: string) => string }) {
  return (
    <Badge variant={ok ? "success" : "warning"}>
      {label ?? (ok ? t("data.status.configured") : t("data.status.notConfigured"))}
    </Badge>
  );
}

export default async function DataSourcesPage() {
  const t = await getTranslations("shell");
  const microsoft = microsoftConfig();
  let powerBi: ReturnType<typeof powerBiConfig> = null;
  let powerBiError: string | null = null;
  try {
    powerBi = powerBiConfig();
  } catch (error) {
    powerBiError = (error as Error).message;
  }
  const pennylane = pennylaneStatus();
  const locale = await getLocale();
  const f = await getFormat();
  // Date et heure (Paris) du dernier rafraîchissement de Fact_Revenue ; base absente = pas d'instantané.
  const snapshot = await getDb()
    .then(loadFactRevenueSnapshotInfo)
    .catch(() => null);
  const refreshedAt = snapshot
    ? new Date(snapshot.fetchedAt).toLocaleString(locale === "fr" ? "fr-FR" : "en-GB", {
        timeZone: "Europe/Paris",
        dateStyle: "long",
        timeStyle: "short",
      })
    : null;

  return (
    <>
      <PageHeader
        title={t("data.title")}
        description={t("data.description")}
        actions={powerBi ? <FactRevenueRefreshButton variant="default" /> : undefined}
      />

      <SectionTitle className="mb-3">{t("data.connections")}</SectionTitle>
      <div className="glass divide-y divide-line">
        <Row title="Microsoft Entra ID" detail={t("data.entra")} status={<Status ok={!!microsoft} t={t} />} />
        <Row
          title="Power BI"
          detail={
            powerBiError ??
            (powerBi
              ? t("data.powerBiConfigured", {
                  workspace: powerBi.workspaceId,
                  dataset: powerBi.datasetId ?? "",
                  hasDataset: powerBi.datasetId ? "yes" : "no",
                })
              : t("data.powerBiHelp"))
          }
          status={<Status ok={!!powerBi} t={t} />}
        />
        <Row
          title={t("data.factRevenueTitle")}
          detail={
            snapshot && refreshedAt
              ? t("data.factRevenueDetail", {
                  when: refreshedAt,
                  user: snapshot.fetchedBy,
                  count: snapshot.rowCount,
                  latest: snapshot.latestInvoiceDate ? f.date(snapshot.latestInvoiceDate) : "none",
                })
              : t("data.factRevenueNever")
          }
          status={<Status ok={!!snapshot} t={t} />}
        />
        <Row
          title="Pennylane"
          detail={t("data.pennylaneDetail", {
            environment: pennylane.environment,
            mode: pennylane.readOnly ? "readOnly" : "write",
            publication: pennylane.dryRun ? "dryRun" : "live",
          })}
          status={
            <Status
              t={t}
              ok={pennylane.configured}
              label={
                pennylane.configured
                  ? pennylane.writesEnabled
                    ? t("data.status.writeEnabled")
                    : t("data.status.readOnly")
                  : undefined
              }
            />
          }
        />
        <Row
          title={t("data.neonTitle")}
          detail={t("data.neonDetail")}
          status={
            <Status
              t={t}
              ok={!!process.env.DATABASE_URL}
              label={process.env.DATABASE_URL ? t("data.status.connected") : t("data.status.local")}
            />
          }
        />
      </div>

      <SectionTitle className="mb-1 mt-8">{t("data.export.title")}</SectionTitle>
      <p className="mb-3 text-sm text-muted-foreground">{t("data.export.description")}</p>
      <PowerBiTableExport disabled={!powerBi} />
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
