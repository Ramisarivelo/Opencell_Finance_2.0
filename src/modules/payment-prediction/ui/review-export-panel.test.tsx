import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { MESSAGES } from "@/i18n/messages";
import { DEFAULT_RESULT_FILTERS } from "../results-contracts";
import { ReviewExportPanel } from "./review-export-panel";

it.each([
  "fr",
  "en",
] as const)("renders a safe pending review shell in %s without decision or download before GET", (locale) => {
  const html = renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]} timeZone="UTC">
      <ReviewExportPanel
        jobId="11111111-1111-4111-8111-111111111111"
        runId="22222222-2222-4222-8222-222222222222"
        filters={DEFAULT_RESULT_FILTERS}
        canReview={true}
      />
    </NextIntlClientProvider>,
  );
  expect(html).toContain("INT04/INT05");
  expect(html).not.toContain("<textarea");
  expect(html).not.toContain('type="checkbox"');
  expect(html).not.toContain("/export?");
});
