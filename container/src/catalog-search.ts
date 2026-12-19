/**
 * Catalog search ranks admitted metadata only. Tool lookup keeps every hit,
 * while multiword skill searches can decline weak workflow matches.
 * Callers filter permissions before ranking. No schemas or files are loaded.
 */
export function searchCatalog<T>(
  entries: readonly T[],
  query: string,
  metadata: (entry: T) => {
    name: string;
    description: string;
    keywords?: string;
  },
  options?: { weakMatchLimit: number },
): T[] {
  // Engineering choice, 2026-09-10: bound lexical work; semantic search deferred.
  const phrase = query.trim().toLowerCase().slice(0, 256);
  const words = (text: string): string[] =>
    text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const terms = [...new Set(words(phrase))]
    .slice(0, 12)
    .map((word) => ({ word, count: 0 }));
  const limit = terms.length > 1 ? options?.weakMatchLimit : undefined;
  const candidates = entries.map((entry) => {
    const { name, description, keywords = '' } = metadata(entry);
    const nameWords = new Set(words(name));
    const bodyWords = new Set(words(`${description} ${keywords}`));
    const hits = [];
    let score = 0;
    for (const term of terms) {
      const inName = nameWords.has(term.word);
      if (!inName && !bodyWords.has(term.word)) continue;
      if (limit === undefined) score += inName ? 5 : 1;
      else {
        term.count++;
        hits.push({ term, inName });
      }
    }
    return {
      entry,
      name,
      hits,
      score,
      matched: 0,
      exact: name.toLowerCase() === phrase,
    };
  });

  // Engineering choice, 2026-12-19: in multiword skill searches ignore terms
  // shared by over a quarter of the pool (allow one page in small pools).
  // Use inverse document frequency with a one-bit name bonus. Tools and
  // single keywords retain the original 5:1 name weighting and all matches.
  let minimum = 0;
  if (limit !== undefined) {
    const maxFrequency = Math.max(limit, entries.length / 4);
    for (const candidate of candidates) {
      for (const { term, inName } of candidate.hits) {
        // A whole skill name stays distinctive even when many descriptions cite it.
        const frequency =
          candidate.name.toLowerCase() === term.word ? 1 : term.count;
        if (frequency > maxFrequency) continue;
        candidate.matched++;
        candidate.score +=
          Math.log2((entries.length + 1) / frequency) + Number(inName);
      }
      minimum = Math.max(minimum, candidate.score / 2);
    }
  }

  // Apply both cutoffs before pagination so changing page size keeps rank.
  return candidates
    .filter(
      ({ score, exact }) => !phrase || exact || (score > 0 && score >= minimum),
    )
    .sort(
      (a, b) =>
        Number(b.exact) - Number(a.exact) ||
        b.score - a.score ||
        a.name.localeCompare(b.name),
    )
    .filter(
      ({ matched }, index) =>
        limit === undefined || index < limit || matched > 1,
    )
    .map(({ entry }) => entry);
}
