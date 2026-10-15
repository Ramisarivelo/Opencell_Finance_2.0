import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Row } from "./types";
import { parseCsv } from "./workbook-reader";

/**
 * Accès aux jeux d'essai de l'ancienne application (tests Vitest uniquement) :
 * `legacy/tests/cutoff/fixtures/*.csv`, lus comme `pd.read_csv(sep=";")`.
 */

export const FIXTURES_DIR = join(process.cwd(), "legacy", "tests", "cutoff", "fixtures");

export function fixtureText(name: string): string {
  return readFileSync(join(FIXTURES_DIR, name), "utf-8").replace(/^﻿/, "");
}

export function fixtureBuffer(name: string): ArrayBuffer {
  const buffer = readFileSync(join(FIXTURES_DIR, name));
  return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer;
}

/** Lignes du CSV sous forme de dictionnaires (cellule vide → null). */
export function fixtureRows(name: string): Row[] {
  const [header, ...rows] = parseCsv(fixtureText(name), ";").filter((row) =>
    row.some((value) => value !== ""),
  );
  return rows.map((values) =>
    Object.fromEntries(
      header.map((column, index) => [column, values[index] === "" ? null : (values[index] ?? null)]),
    ),
  );
}
