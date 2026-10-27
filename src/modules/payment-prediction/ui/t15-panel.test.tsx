import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { MESSAGES } from "@/i18n/messages";
import { T15Panel } from "./t15-panel";

it.each([
  "fr",
  "en",
] as const)("renders safe T15 boundaries in %s without auto-generated evidence or editable payment dates", (locale) => {
  const html = renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]} timeZone="UTC">
      <T15Panel
        jobId="11111111-1111-4111-8111-111111111111"
        runId="22222222-2222-4222-8222-222222222222"
        canEdit={true}
        canTechnical={true}
      />
    </NextIntlClientProvider>,
  );
  expect(html).toContain("T15");
  expect(html).not.toContain('type="date"');
  expect(html).not.toContain('type="checkbox"');
  expect(html).not.toContain("APPROVED");
});
