/**
 * Port de `difflib.SequenceMatcher(None, a, b).ratio()` (algorithme de
 * Ratcliff/Obershelp, sans heuristique « junk » : les intitulés comparés
 * font toujours moins de 200 caractères).
 */
function longestMatch(a: string, b: string, aLo: number, aHi: number, bLo: number, bHi: number) {
  const b2j = new Map<string, number[]>();
  for (let j = bLo; j < bHi; j++) {
    const list = b2j.get(b[j]);
    if (list) list.push(j);
    else b2j.set(b[j], [j]);
  }
  let bestI = aLo;
  let bestJ = bLo;
  let bestSize = 0;
  let j2len = new Map<number, number>();
  for (let i = aLo; i < aHi; i++) {
    const next = new Map<number, number>();
    for (const j of b2j.get(a[i]) ?? []) {
      if (j < bLo) continue;
      if (j >= bHi) break;
      const k = (j2len.get(j - 1) ?? 0) + 1;
      next.set(j, k);
      if (k > bestSize) {
        bestI = i - k + 1;
        bestJ = j - k + 1;
        bestSize = k;
      }
    }
    j2len = next;
  }
  return { i: bestI, j: bestJ, size: bestSize };
}

function matchingCharacters(a: string, b: string): number {
  const queue: [number, number, number, number][] = [[0, a.length, 0, b.length]];
  let matches = 0;
  while (queue.length) {
    const [aLo, aHi, bLo, bHi] = queue.pop() as [number, number, number, number];
    const { i, j, size } = longestMatch(a, b, aLo, aHi, bLo, bHi);
    if (size) {
      matches += size;
      if (aLo < i && bLo < j) queue.push([aLo, i, bLo, j]);
      if (i + size < aHi && j + size < bHi) queue.push([i + size, aHi, j + size, bHi]);
    }
  }
  return matches;
}

export function sequenceRatio(a: string, b: string): number {
  const total = a.length + b.length;
  if (!total) return 1;
  return (2 * matchingCharacters(a, b)) / total;
}
