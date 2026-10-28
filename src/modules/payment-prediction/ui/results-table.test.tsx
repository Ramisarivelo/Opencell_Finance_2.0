import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { MESSAGES } from "@/i18n/messages";
import { DEFAULT_RESULT_FILTERS } from "../results-contracts";
import { ResultsFilters } from "./results-filters";
import { syntheticResults } from "./results-synthetic.test-support";
import { ResultsTable } from "./results-table";

it.each([
  "fr",
  "en",
] as const)("renders inline All/BC/SF search, explanation and missing indicators in %s", (locale) => {
  const html = renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]} timeZone="UTC">
      <ResultsFilters value={DEFAULT_RESULT_FILTERS} onChange={() => {}} />
      <ResultsTable data={syntheticResults()} />
    </NextIntlClientProvider>,
  );
  expect(html).toContain('value="ALL"');
  expect(html).toContain('value="BC"');
  expect(html).toContain('value="SF"');
  expect(html).toContain('type="search"');
  expect(html).toContain("<details");
  expect(html).toContain('tabindex="0"');
  expect(html).toContain("14/11/2026");
  expect(html).toContain("01/11/2026");
  expect(html).toContain(locale === "fr" ? "Non fourni" : "Not supplied");
  expect(html).not.toContain("0 %");
  expect(html).not.toContain("Date paid");
  expect(html).toContain("Sales Funnels");
  expect(html).toContain("Board Forecast");
});
