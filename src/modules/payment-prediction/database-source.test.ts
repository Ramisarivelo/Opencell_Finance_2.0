import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addDays } from "@/lib/core/dates";
import type { Db } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import { calculatePaymentDelays } from "./calculation";
import { buildPaymentDelayReport } from "./client-report";
import { latestActivityDate, loadDatabaseSources } from "./database-source";
import { dedupeDatabaseForecast, dedupeDatabaseHistory, mapPredictionSources } from "./source-mapper";
import { rowsHash } from "./source-rows";

const client = new PGlite();
let db: Db;
let snapshotId: string;
const CLIENTS = { "Client A": "CLIENT-A" };
const context = {
  runId: "11111111-1111-4111-8111-111111111111",
  closingDate: "2026-09-30",
  modelVersion: "SYNTHETIC-TEST",
  rulesVersion: "SYNTHETIC-TEST",
  featureVersion: "SYNTHETIC-TEST",
  extractedAt: "2026-09-30T12:00:00Z",
};

const real = (overrides: Partial<typeof schema.factRevenueLine.$inferInsert> = {}) => ({
  snapshotId,
  invoiceId: "F-1",
  invoiceLineId: "L-1",
  endCustomer: "Client A",
  billableCustomer: "Client A SAS",
  longCode: "P-001",
  project: "Projet A",
  revenueCategory: "License",
  invoiceDate: "2026-08-01",
  datePaid: "2026-08-31",
  paymentStatus: "Paid",
  baseAmountExVat: "100.00",
  currency: "EUR",
  source: "Pennylane",
  transType: "Invoice",
  period: "2026-08",
  periodMonth: "2026-08",
  ...overrides,
});

async function publish(closingMonth: string, scenarios: string[], invoiceDate = "2026-11-01") {
  const runId = randomUUID();
  await db.insert(schema.billingRevenueRun).values({
    id: runId,
    createdBy: "test@synthetic.example",
    closingMonth,
    sourceKind: "import",
    sourceRef: "synthetic.xlsx",
    options: {} as never,
    status: "active",
  });
  await db.insert(schema.billingRevenueLine).values(
    scenarios.map((scenario, index) => ({
      runId,
      lineNo: index + 1,
      scenario,
      endCustomer: "Client A",
      billableCustomer: "Client A SAS",
      shortCode: "A",
      longCode: "P-001",
      project: "Projet A",
      transType: "Forecast",
      source: "Forecast",
      revenueCategory: "License",
      invoiceDate,
      periodStartDate: invoiceDate,
      periodEndDate: "2026-11-30",
      paymentStatus: "Unpaid",
      datePaymentExpected: "2026-12-01",
      currency: "EUR",
      baseAmountExVat: index === 0 ? "100.00" : "200.00",
    })),
  );
}

beforeAll(async () => {
  await client.exec("CREATE ROLE powerbi_reader");
  const typed = drizzle({ client, schema, casing: "snake_case" });
  await migrate(typed, { migrationsFolder: "drizzle" });
  db = typed as unknown as Db;
  const [snapshot] = await db
    .insert(schema.factRevenueSnapshot)
    .values({ fetchedBy: "test@synthetic.example", datasetId: "SYNTHETIC", rowCount: 3 })
    .returning({ id: schema.factRevenueSnapshot.id });
  snapshotId = snapshot.id;
  await db.insert(schema.factRevenueLine).values([
    real(),
    // Répétition de la même ligne sur une autre période : repliée à la lecture.
    real({ seq: 1, period: "2026-09", periodMonth: "2026-09" }),
    // Ligne hors réel : ignorée par l'historique.
    real({ invoiceId: "X-1", source: "Forecast", transType: "Forecast" }),
  ]);
  await publish("2026-09", ["BC", "SF", "MC", "WC"]);
  // Publication d'un mois postérieur à l'arrêté : ne doit pas être lue.
  await publish("2026-10", ["BC"], "2026-12-01");
}, 30_000);
afterAll(async () => {
  await client.close();
});

describe("Sources du module Prédiction lues en base", () => {
  it("lit Fact_Revenue stocké et la facturation publiée de l'arrêté, tous scénarios", async () => {
    const sources = await loadDatabaseSources(db, "2026-09-30");
    expect(sources.datasetId).toBe(snapshotId);
    expect(sources.consistency).toBe("DATABASE_SNAPSHOT");
    expect(JSON.parse(sources.refreshStamp)).toMatchObject({
      factRevenueSnapshotId: snapshotId,
      forecastMonth: "2026-09",
    });
    expect(sources.history.rows).toHaveLength(1);
    expect(sources.history.rows[0]).toMatchObject({ Source: "Pennylane", "End customer": "Client A" });
    expect(sources.forecast.rows.map((row) => row.Scenario)).toEqual(["BC", "MC", "SF", "WC"]);
    expect(sources.forecast.sha256).toBe(rowsHash(sources.forecast.rows));
  });

  it("produit des lignes acceptées telles quelles par le mapper", async () => {
    const sources = await loadDatabaseSources(db, "2026-09-30");
    const mapped = mapPredictionSources(sources, context, CLIENTS);
    expect(mapped.reviews).toEqual([]);
    expect(mapped.excluded).toEqual([]);
    expect(mapped.request.historicalInvoices).toHaveLength(1);
    expect(mapped.request.forecastEvents).toHaveLength(4);
    expect(new Set(mapped.request.forecastEvents.map((event) => event.eventId)).size).toBe(1);
    expect(mapped.request.forecastEvents.every((event) => event.clientId === "CLIENT-A")).toBe(true);
  });

  it("se replie sur le dernier mois publié avant l'arrêté", async () => {
    const sources = await loadDatabaseSources(db, "2026-09-30");
    const later = await loadDatabaseSources(db, "2026-12-31");
    expect(JSON.parse(sources.refreshStamp).forecastMonth).toBe("2026-09");
    expect(JSON.parse(later.refreshStamp).forecastMonth).toBe("2026-10");
  });

  it("va de la base au tableau client : factures uniques, scénarios réunis, nom d'origine", async () => {
    const [snapshot] = await db
      .insert(schema.factRevenueSnapshot)
      .values({ fetchedBy: "test@synthetic.example", datasetId: "SYNTHETIC-E2E", rowCount: 18 })
      .returning({ id: schema.factRevenueSnapshot.id });
    const delays = [10, 20, 30, 40, 50, 60];
    // Six factures payées de trois lignes chacune : la médiane se calcule par facture, pas par ligne.
    const lines = delays.flatMap((delay, index) =>
      [1, 2, 3].map((line) =>
        real({
          snapshotId: snapshot.id,
          invoiceId: `E-${index + 1}`,
          invoiceLineId: `E-${index + 1}-${line}`,
          invoiceDate: "2026-01-01",
          datePaid: addDays("2026-01-01", delay),
          period: "2026-01",
          periodMonth: "2026-01",
        }),
      ),
    );
    await db.insert(schema.factRevenueLine).values(lines);

    const sources = await loadDatabaseSources(db, "2026-09-30");
    const history = dedupeDatabaseHistory(sources.history.rows as never[]).rows;
    const forecast = dedupeDatabaseForecast(sources.forecast.rows as never[]).rows;
    const report = buildPaymentDelayReport(
      calculatePaymentDelays({
        closingDate: "2026-09-30",
        historicalInvoices: history,
        forecastEvents: forecast,
      }).predictions,
    );

    expect(history).toHaveLength(6);
    expect(forecast).toHaveLength(4);
    expect(report.rows).toHaveLength(1);
    expect(report.rows[0]).toMatchObject({
      clientLabel: "Client A",
      method: "CLIENT_MEDIAN",
      paymentCount: 6,
      eventCount: 1,
    });
    // Délais 10..60 j, un par facture : P25 = 22,5, médiane = 35, P75 = 47,5.
    expect(report.rows[0]).toMatchObject({ lowerDays: 22.5, delayDays: 35, upperDays: 47.5 });
    expect(report.rows[0].lowerDays).toBeLessThanOrEqual(report.rows[0].delayDays);
    expect(report.rows[0].delayDays).toBeLessThanOrEqual(report.rows[0].upperDays);
    expect(report.summary).toMatchObject({ clientsCovered: 1, uniqueEvents: 1 });
  });

  it("sans arrêté demandé, s'arrête à la dernière activité réelle de l'instantané", async () => {
    const [snapshot] = await db
      .insert(schema.factRevenueSnapshot)
      .values({ fetchedBy: "test@synthetic.example", datasetId: "SYNTHETIC-AUTO", rowCount: 2 })
      .returning({ id: schema.factRevenueSnapshot.id });
    await db.insert(schema.factRevenueLine).values([
      real({ snapshotId: snapshot.id, invoiceId: "A-1", invoiceDate: "2026-10-20", datePaid: "2026-10-25" }),
      // Une facture prévisionnelle plus récente ne compte pas : seul le réel fixe l'arrêté.
      real({ snapshotId: snapshot.id, invoiceId: "A-2", source: "Forecast", invoiceDate: "2026-10-30" }),
    ]);

    const sources = await loadDatabaseSources(db, null);
    expect(sources.closingDate).toBe("2026-10-25");
    expect(sources.datasetId).toBe(snapshot.id);
    expect(JSON.parse(sources.refreshStamp).forecastMonth).toBe("2026-10");
  });
});

describe("latestActivityDate", () => {
  const line = (invoiceDate: string | null, datePaid: string | null, source = "Pennylane") => ({
    invoiceDate,
    datePaid,
    source,
  });

  it("prend le plus récent entre dates de facture et de paiement réels", () => {
    expect(
      latestActivityDate([line("2026-03-01", "2026-04-10"), line("2026-05-02", null)], "2026-12-31"),
    ).toBe("2026-05-02");
    expect(latestActivityDate([line("2026-03-01", "2026-06-10")], "2026-12-31")).toBe("2026-06-10");
  });

  it("ignore le prévisionnel, les dates vides et les dates futures", () => {
    expect(
      latestActivityDate(
        [line("2026-03-01", null), line("2026-09-01", null, "Forecast"), line("2027-01-01", null)],
        "2026-12-31",
      ),
    ).toBe("2026-03-01");
    expect(latestActivityDate([line(null, null)], "2026-12-31")).toBeNull();
    expect(latestActivityDate([], "2026-12-31")).toBeNull();
  });

  it("accepte Legacy comme source réelle", () => {
    expect(latestActivityDate([line("2026-02-01", null, "legacy")], "2026-12-31")).toBe("2026-02-01");
  });
});
