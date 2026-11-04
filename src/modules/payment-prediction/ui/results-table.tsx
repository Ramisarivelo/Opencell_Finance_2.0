"use client";
import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useFormat } from "@/i18n/use-format";
import type { ResultsPage, ResultViewRow } from "../results-contracts";

const knownReasons = new Set([
  "FROZEN_CLIENT_MEDIAN",
  "FROZEN_COX_P50",
  "FROZEN_RSF_P50",
  "SELECTOR_NO_APPROVED_ROUTE",
  "MEDIAN_FALLBACK_NOT_APPROVED",
  "P50_NOT_IDENTIFIABLE",
  "COX_NOT_CONVERGED",
  "RSF_NO_TREES",
  "MODEL_ARTIFACT_UNAVAILABLE",
  "MEDIAN_ARTIFACT_UNAVAILABLE",
  "APPROVED_CATEGORY_MEDIAN",
  "APPROVED_GLOBAL_MEDIAN",
]);
function Explanation({ row, data }: { row: ResultViewRow; data: ResultsPage }) {
  const t = useTranslations("prediction.results");
  const f = useFormat();
  const item = (label: string, value: string | null) => (
    <div key={label}>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="mt-1 break-words text-ink">{value ?? "—"}</dd>
    </div>
  );
  return (
    <details className="relative">
      <summary className="cursor-pointer text-xs font-medium text-brand-text">{t("explain")}</summary>
      <div className="absolute top-full right-0 z-20 mt-2 max-h-[70vh] w-[min(42rem,85vw)] overflow-y-auto rounded-md border border-border bg-popover p-4 text-left text-xs shadow-lg backdrop-blur-xl">
        <p>{row.method ? t(`explanations.${row.method}`) : t("noEstimate")}</p>
        <ul className="my-3 list-disc space-y-1 pl-4">
          {[...new Set(row.reasonCodes)].map((code) => (
            <li key={code}>
              {knownReasons.has(code) ? t(`reasons.${code}`) : t("providedReason")}{" "}
              <code className="break-all text-muted-foreground">{code}</code>
            </li>
          ))}
        </ul>
        <dl className="grid gap-3 sm:grid-cols-2">
          {item(t("clientId"), row.clientId)}
          {item(t("eventId"), row.eventId)}
          {item(t("invoiceId"), row.invoiceId)}
          {item(t("code"), row.longCode ?? row.shortCode)}
          {item(t("category"), row.revenueCategory)}
          {item(t("subcategory"), row.revenueSubCategory)}
          {item(
            t("sourceDate"),
            row.sourceExpectedPaymentDate ? f.date(row.sourceExpectedPaymentDate) : null,
          )}
          {item(t("dueDate"), row.dueDate ? f.date(row.dueDate) : null)}
          {item(t("terms"), row.paymentTerms)}
          {item(t("support"), f.number(row.historyInvoiceCount, 0))}
          {item(
            t("delay"),
            row.predictedDelayDays === null
              ? null
              : t("days", { value: f.number(row.predictedDelayDays, 1) }),
          )}
          {item(
            t("period"),
            row.periodStartDate && row.periodEndDate
              ? `${f.date(row.periodStartDate)} – ${f.date(row.periodEndDate)}`
              : null,
          )}
          {item(
            t("confidence"),
            row.confidence?.value == null ? t("notProvided") : `${f.number(row.confidence.value * 100, 1)} %`,
          )}
          {item(t("confidenceKind"), row.confidence?.kind ?? null)}
          {item(
            t("calibration"),
            row.confidence ? t(row.confidence.calibrated ? "calibrated" : "notCalibrated") : t("notProvided"),
          )}
          {item(
            t("interval"),
            row.interval
              ? `${f.date(row.interval.lower)} – ${f.date(row.interval.upper)} (${f.number(row.interval.level * 100, 0)} %)`
              : t("notProvided"),
          )}
        </dl>
        <p className="mt-3 text-muted-foreground">{t("confidenceHint")}</p>
        <p className="mt-3 break-all figure text-muted-foreground">
          {t("versions", {
            model: data.modelVersion,
            rules: data.rulesVersion,
            features: data.featureVersion,
          })}
        </p>
      </div>
    </details>
  );
}
export function ResultsTable({ data }: { data: ResultsPage }) {
  const t = useTranslations("prediction.results");
  const f = useFormat();
  if (!data.rows.length)
    return (
      <p className="rounded-md border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
        {t("empty")}
      </p>
    );
  return (
    // Valeurs regroupées deux à deux (client / projet, code / scénario, dates, statut / méthode,
    // montant / devise) : le tableau tient dans la largeur sans défilement horizontal.
    <Table
      tabIndex={0}
      aria-label={t("tableLabel")}
      className="outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <TableCaption className="sr-only">{t("tableCaption")}</TableCaption>
      <TableHeader>
        <TableRow>
          <TableHead scope="col">
            {t("customer")}
            <span className="block font-normal">{t("project")}</span>
          </TableHead>
          <TableHead scope="col">
            {t("code")}
            <span className="block font-normal">{t("scenario")}</span>
          </TableHead>
          <TableHead scope="col">
            {t("predictedDate")}
            <span className="block font-normal">{t("invoiceDate")}</span>
          </TableHead>
          <TableHead scope="col">
            {t("status")}
            <span className="block font-normal">{t("method")}</span>
          </TableHead>
          <TableHead scope="col" className="hidden text-right xl:table-cell">
            {t("support")}
          </TableHead>
          <TableHead scope="col" className="text-right">
            {t("amount")}
            <span className="block font-normal">{t("currency")}</span>
          </TableHead>
          <TableHead scope="col" className="w-24">
            <span className="sr-only">{t("details")}</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {data.rows.map((row) => (
          <TableRow key={JSON.stringify([row.eventId, row.scenario])}>
            <TableCell>
              <span className="block font-medium text-ink">{row.customer ?? row.clientId}</span>
              <span className="block text-xs text-muted-foreground">{row.project ?? "—"}</span>
            </TableCell>
            <TableCell>
              <span className="figure block text-xs">{row.longCode ?? row.shortCode ?? "—"}</span>
              <span className="block text-xs text-muted-foreground">{row.scenario}</span>
            </TableCell>
            <TableCell>
              <span className="figure block font-semibold text-brand-text">
                {row.predictedDatePaymentExpected ? f.date(row.predictedDatePaymentExpected) : "—"}
              </span>
              <span className="figure block text-xs text-muted-foreground">{f.date(row.invoiceDate)}</span>
            </TableCell>
            <TableCell>
              <Badge
                variant={
                  row.status === "ESTIMATED" ? "info" : row.status === "REVIEW" ? "warning" : "secondary"
                }
              >
                {t(`statuses.${row.status}`)}
              </Badge>
              <span className="mt-0.5 block text-xs text-muted-foreground">
                {row.method ? t(`methods.${row.method}`) : "—"}
              </span>
            </TableCell>
            <TableCell className="figure hidden text-right xl:table-cell">
              {f.number(row.historyInvoiceCount, 0)}
            </TableCell>
            <TableCell className="text-right">
              <span className="figure block">
                {row.baseAmountExVat === null ? "—" : f.number(row.baseAmountExVat, 2)}
              </span>
              <span className="block text-xs text-muted-foreground">
                {row.currency ?? t("unknownCurrency")}
              </span>
            </TableCell>
            <TableCell className="text-right">
              <Explanation row={row} data={data} />
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
