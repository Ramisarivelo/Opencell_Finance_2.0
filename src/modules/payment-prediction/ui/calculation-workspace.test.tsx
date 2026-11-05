import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { MESSAGES } from "@/i18n/messages";
import type { PaymentDelayClientReport } from "../client-report";
import { CalculationReportView, ClientCalculationWorkspace } from "./calculation-workspace";

const report: PaymentDelayClientReport = {
  closingDate: "2026-09-30",
  publicationAuthorized: false,
  rows: [
    {
      clientId: "acme",
      clientLabel: "ACME SA",
      category: "Software",
      delayDays: 20,
      lowerDays: 10,
      upperDays: 30,
      method: "CATEGORY_MEDIAN",
      paymentCount: 2,
      reason: "Moins de cinq paiements client ; repli sur la catégorie de revenu.",
      eventCount: 3,
    },
  ],
  summary: {
    clientsCovered: 1,
    uniqueEvents: 3,
    globalMedianDelayDays: 20,
    methodCounts: { CLIENT_MEDIAN: 0, COX: 0, CATEGORY_MEDIAN: 1, GLOBAL_MEDIAN: 0 },
  },
};

function render(node: React.ReactNode) {
  return renderToStaticMarkup(
    <NextIntlClientProvider locale="fr" messages={MESSAGES.fr} timeZone="UTC">
      {node}
    </NextIntlClientProvider>,
  );
}

it("calcule à l'arrêté automatique, sans choix de date, et réserve le lancement au rôle éditeur", () => {
  const html = render(<ClientCalculationWorkspace canCalculate={false} />);
  expect(html).toContain('data-testid="prediction-calculation-workspace"');
  expect(html).not.toContain('type="month"');
  expect(html).toContain("Aucune date à choisir");
  expect(html).toContain('disabled=""');
  expect(html).toContain("Calculer les délais");
  expect(html).toContain("Consultation seule");
  expect(html).not.toContain("python");
  expect(html).not.toContain("worker");
});

it("rend les trois KPI et le tableau client utilisés pour l'export", () => {
  const html = render(<CalculationReportView report={report} exporting={false} onExport={() => undefined} />);
  expect(html).toContain("Clients couverts");
  expect(html).toContain("Répartition par méthode");
  expect(html).toContain("Délai médian global");
  expect(html).toContain('aria-label="Résultats des délais par client et catégorie"');
  expect(html).toContain("ACME SA");
  expect(html).toContain("Software");
  expect(html).toContain("20,0");
  expect(html).toContain("10,0");
  expect(html).toContain("30,0");
  expect(html).toContain("repli sur la catégorie de revenu");
  expect(html).toContain("Exporter le tableau en Excel");
});
