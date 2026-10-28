"use client";
import { useTranslations } from "next-intl";
import { useId } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { DEFAULT_RESULT_FILTERS, RESULT_SCENARIOS, type ResultFilters } from "../results-contracts";

const field =
  "h-9 w-full min-w-0 rounded-md border border-input bg-secondary px-3 text-sm text-ink outline-none focus-visible:ring-3 focus-visible:ring-ring/50 [color-scheme:light] dark:[color-scheme:dark]";
export function ResultsFilters({
  value,
  onChange,
  disabled = false,
}: {
  value: ResultFilters;
  onChange: (value: ResultFilters) => void;
  disabled?: boolean;
}) {
  const t = useTranslations("prediction.results");
  const id = useId();
  const change = (patch: Partial<ResultFilters>) => onChange({ ...value, ...patch, page: 1 });
  return (
    <div className="space-y-3">
      <fieldset
        className="grid gap-3 @min-[480px]:grid-cols-2 @min-[900px]:grid-cols-[180px_minmax(180px,1fr)_165px_190px_100px]"
        aria-label={t("filtersLabel")}
      >
        <div className="space-y-2">
          <Label htmlFor={`${id}-scenario`}>{t("scenario")}</Label>
          <select
            id={`${id}-scenario`}
            value={value.scenario}
            disabled={disabled}
            className={field}
            onChange={(event) => change({ scenario: event.target.value as ResultFilters["scenario"] })}
          >
            <option value="ALL">{t("allScenarios")}</option>
            {RESULT_SCENARIOS.map((code) => (
              <option key={code} value={code}>
                {code}
              </option>
            ))}
          </select>
        </div>
        <div className="min-w-0 space-y-2">
          <Label htmlFor={`${id}-q`}>{t("search")}</Label>
          <Input
            id={`${id}-q`}
            type="search"
            value={value.q}
            maxLength={120}
            disabled={disabled}
            placeholder={t("searchPlaceholder")}
            onChange={(event) => change({ q: event.target.value })}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor={`${id}-status`}>{t("status")}</Label>
          <select
            id={`${id}-status`}
            value={value.status}
            disabled={disabled}
            className={field}
            onChange={(event) => change({ status: event.target.value as ResultFilters["status"] })}
          >
            {["ALL", "ESTIMATED", "REVIEW", "UNAVAILABLE", "OUT_OF_SCOPE"].map((status) => (
              <option key={status} value={status}>
                {t(`statuses.${status}`)}
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-2">
          <Label htmlFor={`${id}-method`}>{t("method")}</Label>
          <select
            id={`${id}-method`}
            value={value.method}
            disabled={disabled}
            className={field}
            onChange={(event) => change({ method: event.target.value as ResultFilters["method"] })}
          >
            {["ALL", "CLIENT_MEDIAN", "COX", "RSF", "APPROVED_FALLBACK"].map((method) => (
              <option key={method} value={method}>
                {t(`methods.${method}`)}
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-2">
          <Label htmlFor={`${id}-size`}>{t("pageSize")}</Label>
          <select
            id={`${id}-size`}
            value={value.pageSize}
            disabled={disabled}
            className={field}
            onChange={(event) =>
              change({ pageSize: Number(event.target.value) as ResultFilters["pageSize"] })
            }
          >
            {[25, 50, 100].map((size) => (
              <option key={size} value={size}>
                {size}
              </option>
            ))}
          </select>
        </div>
      </fieldset>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">{t("filterHint")}</p>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={disabled}
          onClick={() => onChange({ ...DEFAULT_RESULT_FILTERS })}
        >
          {t("reset")}
        </Button>
      </div>
    </div>
  );
}
