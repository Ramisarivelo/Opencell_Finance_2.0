import { desc } from "drizzle-orm";
import { getTranslations } from "next-intl/server";
import { FactRevenueRefreshButton } from "@/components/shared/fact-revenue-refresh-button";
import { KpiCard } from "@/components/shell/kpi-card";
import { PageHeader, SectionTitle } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { getFormat } from "@/i18n/get-format";
import { addMonths, todayParis } from "@/lib/core/dates";
import { getDb } from "@/lib/db";
import { factRevenueSnapshot } from "@/lib/db/schema";
import { pennylaneStatus } from "@/lib/integrations/pennylane/client";
import { microsoftConfig, powerBiConfig } from "@/lib/server/env";
import { loadDiagnostics, lookupCodes } from "@/modules/mrr/server/diagnostics";
import { FactDiagnosticsPanel } from "@/modules/mrr/ui/fact-diagnostics";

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

export default async function DataSourcesPage({
  searchParams,
}: {
  searchParams: Promise<{ code?: string; closing?: string }>;
}) {
  const params = await searchParams;
  const t = await getTranslations("shell");
  const f = await getFormat();
  const query = (params.code ?? "").trim().slice(0, 60);
  const closing = /^20\d{2}-(0[1-9]|1[0-2])$/.test(params.closing ?? "")
    ? (params.closing as string)
    : addMonths(todayParis().slice(0, 7), -1);
  const db = await getDb();
  const diagnostics = await loadDiagnostics(db, closing);
  const lookup = query
    ? lookupCodes(
        diagnostics.real_,
        diagnostics.forecast_,
        query,
        closing,
        diagnostics.forecast.selectedSources,
      )
    : null;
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

  return (
    <>
      <PageHeader
        title={t("data.title")}
        description={t("data.description")}
        actions={powerBi ? <FactRevenueRefreshButton variant="default" /> : undefined}
      />

      <div className="mb-8 grid gap-[18px] sm:grid-cols-2 lg:grid-cols-4">
        <KpiCard
          label={t("data.kpi.lines")}
          value={snapshot ? f.number(snapshot.rowCount, 0) : "—"}
          context={snapshot ? t("data.kpi.linesContext") : t("data.kpi.noExtraction")}
        />
        <KpiCard
          label={t("data.kpi.lastInvoice")}
          value={f.date(snapshot?.latestInvoiceDate)}
          context={t("data.kpi.lastInvoiceContext")}
        />
        <KpiCard
          label={t("data.kpi.extraction")}
          value={snapshot ? f.date(snapshot.fetchedAt.toISOString().slice(0, 10)) : "—"}
          context={snapshot ? t("data.kpi.by", { user: snapshot.fetchedBy }) : t("data.kpi.refreshToLoad")}
        />
        <KpiCard
          label={t("data.kpi.dataset")}
          value={snapshot ? snapshot.datasetId.slice(0, 8) : "—"}
          context={t("data.kpi.datasetContext")}
        />
      </div>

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

      <FactDiagnosticsPanel data={diagnostics} query={query} closing={closing} lookup={lookup} />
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
