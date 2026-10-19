/**
 * Erreurs métier à message traduisible : `message` reste en français (tests, journaux), `code` et
 * `params` servent à produire le texte de l'utilisateur dans sa langue (`errors.<code>`).
 */
export type OverdueErrorCode =
  | "conflict"
  | "invoiceGone"
  | "invalidDate"
  | "invalidOrigin"
  | "invalidRule"
  | "beforeInvoice"
  | "companyMismatch";

export class OverdueError extends Error {
  constructor(
    readonly code: OverdueErrorCode,
    message: string,
    readonly params: Record<string, string | number> = {},
  ) {
    super(message);
  }
}

/** Texte traduit d'une erreur : celui du code si elle en porte un, sinon `fallback`. */
export function errorText(
  t: (key: string, values?: Record<string, string | number>) => string,
  error: unknown,
  fallback: string,
): string {
  return error instanceof OverdueError ? t(`errors.${error.code}`, error.params) : fallback;
}
