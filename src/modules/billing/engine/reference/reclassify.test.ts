import { expect, it } from "vitest";
import { codeSubKey, EMPTY_REFERENCE, type InvoiceProfile } from "./invoice-reference";
import { completionKey, type ManualCompletion } from "./manual";
import { resolveLineProfile } from "./reclassify";

function profile(vatRate: string): InvoiceProfile {
  return {
    invoiceCount: 1,
    latestInvoiceDate: "2026-09-30",
    latestInvoiceId: "INV-1",
    endCustomer: "Client",
    billableCustomer: "Client SAS",
    vatRate,
    revenueCategory: "Licensing",
    revenueSubCategory: "Licence",
    subCategories: ["Licence"],
    shortCode: null,
    longCode: "PROJ",
    project: null,
    dealStatus: null,
    salesStatus: null,
    paymentTerms: null,
    inferredMode: "Monthly",
    anchorDate: "2026-09-01",
    inference: null,
  };
}
const input = { kind: "licensing" as const, customer: "Client", projectCode: "PROJ", subCategory: "Licence" };
const key = completionKey(input.projectCode, input.customer);
const manual: Record<string, ManualCompletion> = {
  [key]: {
    key,
    projectCode: "PROJ",
    customer: "Client",
    values: { vatRate: "0.2", billableCustomer: "Saisie" },
    updatedAt: "2026-10-01",
    updatedBy: "test@example.test",
  },
};

it("donne priorité au code projet et à la TVA facturée sur les compléments", () => {
  const result = resolveLineProfile(
    input,
    {
      ...EMPTY_REFERENCE,
      byCode: { proj: profile("0") },
      byCustomerSub: { [codeSubKey("Client", "Licence")]: profile("0.2") },
    },
    manual,
  );
  expect(result.match).toBe("code");
  expect(result.fields.vatRate).toEqual({ value: "0", source: "invoice" });
  expect(result.fields.billableCustomer.value).toBe("Client SAS");
});

it("rapproche par client et produit puis réutilise le complément en l’absence de facture", () => {
  const fallback = resolveLineProfile(
    input,
    { ...EMPTY_REFERENCE, byCustomerSub: { [codeSubKey("Client", "Licence")]: profile("0") } },
    manual,
  );
  expect(fallback.match).toBe("customer+sub");
  const newProject = resolveLineProfile(input, EMPTY_REFERENCE, manual);
  expect(newProject.match).toBeNull();
  expect(newProject.fields.vatRate).toEqual({ value: "0.2", source: "manual" });
});
