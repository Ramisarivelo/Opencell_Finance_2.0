import type { PennylaneReader, QueryParams } from "./cutoff-types";

/**
 * Outils de parallélisme borné pour les lectures Pennylane.
 *
 * Pennylane limite le débit par jeton (25 appels / 5 s d'après sa documentation) :
 * un nombre de requêtes « en vol » ne suffit pas, il faut aussi cadencer les
 * départs. Le client gère déjà `Retry-After` sur 429 ; `throttledReader` ajoute
 * la cadence et quelques reprises supplémentaires espacées.
 */

export const DEFAULT_CONCURRENCY = 6;
/** Cadence de départ des requêtes (marge sous 25 appels / 5 s). */
export const DEFAULT_MAX_PER_SECOND = 5;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Distributeur de créneaux de départ : au plus `perSecond` appels par seconde. */
export function createRateLimiter(perSecond: number, now: () => number = Date.now) {
  const interval = perSecond > 0 ? 1000 / perSecond : 0;
  let next = 0;
  return async function acquire(): Promise<void> {
    if (interval === 0) return;
    const slot = Math.max(now(), next);
    next = slot + interval;
    const wait = slot - now();
    if (wait > 0) await sleep(wait);
  };
}

export type CallCounter = { calls: number };

export type ThrottleOptions = {
  perSecond?: number;
  /** Reprises sur 429 au-delà de celles du client. */
  rateLimitRetries?: number;
  rateLimitWaitMs?: number;
};

function statusOf(error: unknown): number | undefined {
  const details = (error as { details?: { status?: number } } | null)?.details;
  return details?.status;
}

/** Enveloppe un lecteur : cadence, comptage des appels et reprises sur 429. */
export function throttledReader(
  reader: PennylaneReader,
  counter: CallCounter,
  options: ThrottleOptions = {},
): PennylaneReader {
  const acquire = createRateLimiter(options.perSecond ?? DEFAULT_MAX_PER_SECOND);
  const retries = options.rateLimitRetries ?? 3;
  const wait = options.rateLimitWaitMs ?? 2000;
  return {
    async get<T = unknown>(path: string, params?: QueryParams): Promise<T> {
      for (let attempt = 0; ; attempt++) {
        await acquire();
        counter.calls += 1;
        try {
          return await reader.get<T>(path, params);
        } catch (error) {
          if (statusOf(error) === 429 && attempt < retries) {
            await sleep(wait * (attempt + 1));
            continue;
          }
          throw error;
        }
      }
    },
  };
}

/**
 * Exécute `worker` sur les éléments avec au plus `concurrency` appels en vol.
 * `shouldStop` est évalué avant chaque nouvel élément : les appels déjà
 * démarrés se terminent, aucun nouveau ne part. Retourne les indices traités.
 * La première erreur est conservée, les autres appels en vol se terminent, puis
 * elle est relancée (aucun résultat partiel perdu : `onDone` est appelé au fil de l'eau).
 */
export async function runPool<T>(
  items: readonly T[],
  worker: (item: T, index: number) => Promise<void>,
  options: { concurrency?: number; shouldStop?: () => boolean } = {},
): Promise<{ started: number; error: unknown }> {
  const concurrency = Math.max(1, options.concurrency ?? DEFAULT_CONCURRENCY);
  let cursor = 0;
  let started = 0;
  let failure: unknown = null;
  const lane = async () => {
    while (failure === null && cursor < items.length && !options.shouldStop?.()) {
      const index = cursor++;
      started++;
      try {
        await worker(items[index], index);
      } catch (error) {
        failure ??= error ?? new Error("Erreur inconnue");
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, lane));
  return { started, error: failure };
}
