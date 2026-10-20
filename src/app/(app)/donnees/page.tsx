import { getTranslations } from "next-intl/server";
import { FactRevenueRefreshButton } from "@/components/shared/fact-revenue-refresh-button";
import { PageHeader, SectionTitle } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { pennylaneStatus } from "@/lib/integrations/pennylane/client";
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
