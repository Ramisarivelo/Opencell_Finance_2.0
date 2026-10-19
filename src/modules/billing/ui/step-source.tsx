"use client";
import { FileSpreadsheet, History, Upload } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { useFormat } from "@/i18n/use-format";
import type { BillingSource } from "@/lib/contracts/billing-source";
import { cn } from "@/lib/utils";
import { LoadAnimation, type LoadPhase } from "./load-animation";

export type VersionInfo = {
  id: string;
  closingMonth: string | null;
  validatedAt: string;
  number: number | null;
  validatedBy: string | null;
};
export type SourceMode = "mrr" | "import";

type Props = {
  mode: SourceMode;
  onMode: (mode: SourceMode) => void;
  versions: VersionInfo[] | null;
  selectedVersionId: string | null;
  onPickVersion: (id: string) => void;
  onFile: (file: File) => void;
  phase: LoadPhase;
  source: BillingSource | null;
  fileInfo: { name: string; size: number } | null;
  closing: string;
  onClosing: (value: string) => void;
  factsCount: number | null;
};

export function StepSource(props: Props) {
  const t = useTranslations("billing");
  const f = useFormat();
  const fileRef = useRef<HTMLInputElement>(null);
  const [drag, setDrag] = useState(false);
  const { mode, phase, source } = props;
  const choices: { id: SourceMode; icon: typeof History }[] = [
    { id: "mrr", icon: History },
    { id: "import", icon: FileSpreadsheet },
  ];
  const scenarios = source?.metadata.scenarios.length ?? 0;
  const blocking = source?.errors.length ?? 0;

  return (
    <div className="space-y-4">
      <fieldset className="grid gap-3 border-0 p-0 md:grid-cols-2" data-float>
        <legend className="sr-only">{t("pick.aria")}</legend>
        {choices.map(({ id, icon: Icon }) => (
          <label
            key={id}
            className={cn(
              "glass flex cursor-pointer items-start gap-3 p-4 text-left outline-none transition-[box-shadow,transform]",
              "has-[:focus-visible]:ring-3 has-[:focus-visible]:ring-ring/50",
              mode === id ? "shadow-[0_0_0_1.5px_var(--brand),var(--glass-shadow)]" : "hover:-translate-y-px",
            )}
          >
            <input
              type="radio"
              name="billing-source-mode"
              className="sr-only"
              checked={mode === id}
              onChange={() => props.onMode(id)}
            />
            <Icon className="mt-0.5 size-5 shrink-0 text-brand-text" strokeWidth={1.8} />
            <span className="min-w-0">
              <span className="block font-heading text-[15px] font-semibold text-ink">
                {t(`pick.${id}.title`)}
              </span>
              <span className="mt-0.5 block text-[13px] text-muted-foreground">{t(`pick.${id}.hint`)}</span>
            </span>
          </label>
        ))}
      </fieldset>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
        <div className="glass p-4 md:p-5" data-float>
          {mode === "mrr" ? (
            <fieldset className="space-y-2">
              <legend className="mb-2 text-sm font-medium text-ink">{t("pick.mrr.legend")}</legend>
              {props.versions === null && (
                <p className="text-sm text-muted-foreground">{t("pick.loading")}</p>
              )}
              {props.versions?.length === 0 && (
                <p className="text-sm text-muted-foreground">{t("pick.mrr.empty")}</p>
              )}
              <div className="max-h-72 space-y-2 overflow-auto pr-1">
                {props.versions?.map((v) => {
                  const selected = props.selectedVersionId === v.id;
                  return (
                    <label
                      key={v.id}
                      className={cn(
                        "flex cursor-pointer items-center gap-3 rounded-lg border px-3 py-2.5 transition-colors has-[:focus-visible]:ring-3 has-[:focus-visible]:ring-ring/50",
                        selected ? "border-brand bg-brand-tint/60" : "border-border hover:bg-accent/60",
                      )}
                    >
                      <input
                        type="radio"
                        name="billing-version"
                        className="sr-only"
                        checked={selected}
                        disabled={phase === "reading"}
                        onChange={() => props.onPickVersion(v.id)}
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block text-sm font-semibold text-ink">
                          {v.closingMonth ? f.month(v.closingMonth, true) : t("pick.mrr.noClosing")}
                          {v.number !== null && (
                            <Badge variant="secondary" className="ml-2 align-middle">
                              {t("pick.mrr.version", { number: v.number })}
                            </Badge>
                          )}
                        </span>
                        <span className="block truncate text-xs text-muted-foreground">
                          {t("pick.mrr.validated", {
                            date: f.date(v.validatedAt.slice(0, 10)),
                            author: v.validatedBy ?? "—",
                          })}
                        </span>
                      </span>
                    </label>
                  );
                })}
              </div>
            </fieldset>
          ) : (
            // biome-ignore lint/a11y/noStaticElementInteractions: zone de dépôt, le bouton « Choisir un fichier » reste l’alternative clavier
            <div
              role="presentation"
              onDragOver={(e) => {
                e.preventDefault();
                setDrag(true);
              }}
              onDragLeave={() => setDrag(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDrag(false);
                const file = e.dataTransfer.files?.[0];
                if (file) props.onFile(file);
              }}
              className={cn(
                "grid min-h-44 place-items-center rounded-lg border border-dashed p-6 text-center transition-colors",
                drag ? "border-brand bg-brand-tint/60" : "border-border",
              )}
            >
              <div className="space-y-3">
                <Upload className="mx-auto size-6 text-brand-text" strokeWidth={1.8} />
                <p className="text-sm text-ink">{t("pick.import.drop")}</p>
                <button
                  type="button"
                  disabled={phase === "reading"}
                  onClick={() => fileRef.current?.click()}
                  className="rounded-lg border border-border bg-background/70 px-3 py-1.5 text-sm font-medium text-ink outline-none transition-colors hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50"
                >
                  {t("pick.import.choose")}
                </button>
                <p className="text-xs text-muted-foreground">{t("pick.import.formats")}</p>
                <input
                  ref={fileRef}
                  type="file"
                  accept=".xlsx,.xlsm"
                  aria-label={t("pick.import.aria")}
                  className="sr-only"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) props.onFile(file);
                    e.target.value = "";
                  }}
                />
              </div>
            </div>
          )}
        </div>

        <div className="glass flex flex-col gap-4 p-4 md:p-5" data-float>
          <div className="flex items-center gap-3" aria-live="polite">
            <LoadAnimation phase={phase} label={t(`pick.state.${phase}`)} />
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold text-ink">
                {phase === "reading"
                  ? t("pick.state.reading")
                  : source
                    ? source.metadata.sourceName
                    : t("pick.state.idle")}
              </p>
              <p className="truncate text-xs text-muted-foreground">
                {source && phase !== "reading"
                  ? t("pick.summary", {
                      scenarios,
                      lines: f.number(source.records.length, 0),
                      format: source.metadata.format,
                    })
                  : props.fileInfo
                    ? `${props.fileInfo.name} · ${f.size(props.fileInfo.size)}`
                    : t("pick.state.hint")}
              </p>
              {source && blocking > 0 && phase !== "reading" && (
                <Badge variant="danger" className="mt-1">
                  {t("pick.blocking", { count: blocking })}
                </Badge>
              )}
            </div>
          </div>
          <label htmlFor="billing-closing" className="space-y-1.5 text-sm font-medium text-ink">
            {t("source.closingLabel")}
            <Input
              id="billing-closing"
              type="month"
              value={props.closing}
              disabled={!source}
              aria-invalid={source ? !/^\d{4}-(0[1-9]|1[0-2])$/.test(props.closing) : undefined}
              onChange={(e) => props.onClosing(e.target.value)}
            />
            <span className="block text-xs font-normal text-muted-foreground">
              {!source
                ? t("pick.closing.waiting")
                : source.metadata.closingMonth
                  ? t("pick.closing.prefilled", { month: f.month(source.metadata.closingMonth, true) })
                  : t("pick.closing.unknown")}
            </span>
          </label>
          <p className="mt-auto text-xs text-muted-foreground">
            {props.factsCount !== null
              ? t("source.facts", { count: props.factsCount })
              : t("source.factsMissing")}
          </p>
        </div>
      </div>
    </div>
  );
}
