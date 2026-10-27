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
    <details>
      <summary className="cursor-pointer text-xs font-medium text-brand-text">{t("explain")}</summary>
      <div className="mt-3 max-w-2xl whitespace-normal rounded-md border border-border bg-secondary p-4 text-xs">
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
    <Table
      tabIndex={0}
      aria-label={t("tableLabel")}
      className="min-w-[1120px] outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <TableCaption className="sr-only">{t("tableCaption")}</TableCaption>
      <TableHeader>
        <TableRow>
          {[
            "customer",
            "project",
            "code",
            "scenario",
            "invoiceDate",
            "predictedDate",
            "status",
            "method",
            "support",
            "amount",
            "currency",
            "details",
          ].map((column) => (
            <TableHead key={column} scope="col">
              {t(column)}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {data.rows.map((row) => (
          <TableRow key={JSON.stringify([row.eventId, row.scenario])}>
            <TableCell className="max-w-44 whitespace-normal break-words font-medium">
              {row.customer ?? row.clientId}
            </TableCell>
            <TableCell className="max-w-40 whitespace-normal break-words">{row.project ?? "—"}</TableCell>
            <TableCell className="figure">{row.longCode ?? row.shortCode ?? "—"}</TableCell>
            <TableCell>{row.scenario}</TableCell>
            <TableCell className="figure">{f.date(row.invoiceDate)}</TableCell>
            <TableCell className="figure font-semibold text-brand-text">
              {row.predictedDatePaymentExpected ? f.date(row.predictedDatePaymentExpected) : "—"}
            </TableCell>
            <TableCell>
              <Badge
                variant={
                  row.status === "ESTIMATED" ? "info" : row.status === "REVIEW" ? "warning" : "secondary"
                }
              >
                {t(`statuses.${row.status}`)}
              </Badge>
            </TableCell>
            <TableCell>{row.method ? t(`methods.${row.method}`) : "—"}</TableCell>
            <TableCell className="figure">{f.number(row.historyInvoiceCount, 0)}</TableCell>
            <TableCell className="figure text-right">
              {row.baseAmountExVat === null ? "—" : f.number(row.baseAmountExVat, 2)}
            </TableCell>
            <TableCell>{row.currency ?? t("unknownCurrency")}</TableCell>
            <TableCell>
              <Explanation row={row} data={data} />
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
