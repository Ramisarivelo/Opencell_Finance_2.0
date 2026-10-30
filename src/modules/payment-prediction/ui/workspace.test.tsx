import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { MESSAGES } from "@/i18n/messages";
import { errorMessageKey } from "./errors";
import { PredictionWorkspace } from "./workspace";

it.each([
  "fr",
  "en",
] as const)("renders accessible BIOS preparation without inventing results: %s", (locale) => {
  const html = renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]} timeZone="UTC">
      <PredictionWorkspace
        access={{
          canRead: true,
          canCancel: true,
          canLaunch: false,
          blockers: ["MODEL_APPROVAL_PENDING", "WORKER_TARGET_VALIDATION_PENDING", "BACKEND_DISABLED"],
        }}
      />
    </NextIntlClientProvider>,
  );
  expect(html).toContain('data-testid="prediction-workspace"');
  expect(html).toContain('type="month"');
  expect(html).toContain('min="2000-01"');
  expect(html).toContain('max="2100-12"');
  expect(html).toContain("aria-describedby=");
  expect(html).toContain('disabled=""');
  expect(html).toContain("lg:grid-cols-");
  expect(html).toContain("flex-wrap");
  expect(html).toContain("glass");
  expect(html).toContain("Fact_Revenue");
  expect(html.toLowerCase()).toContain(
    locale === "fr" ? "aucune estimation" : "no estimates will be created",
  );
  expect(html).not.toContain("predictedDatePaymentExpected");
  expect(html).not.toContain('data-slot="progress"');
  expect(html).toContain(locale === "fr" ? "Non publié" : "Not published");
  expect(html).not.toMatch(/#[0-9a-fA-F]{6}/); // existing semantic tokens, no hardcoded theme palette
});
it.each([
  ["MODEL_APPROVAL_PENDING", "approval"],
  ["MANIFEST_HASH_MISMATCH", "approval"],
  ["PREDICTION_UNAUTHENTICATED", "session"],
  ["HTTP_401", "source"],
  ["UNKNOWN_CODE", "unknown"],
])("maps safe error %s to a localized explanation", (code, key) => expect(errorMessageKey(code)).toBe(key));
