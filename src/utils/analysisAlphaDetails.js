const detailCommand = 'search_alpha_in_all_collections';

export function alphaCollection(alpha) {
  const source = alpha?.collection;
  // Ignore labels that older Analysis rows could have acquired from a miss or an auxiliary record.
  return source && !['unknown', 'alpha_pnls', 'alpha_correlations'].includes(source) ? source : undefined;
}

function lookupOptions(embedding, collection, collections) {
  return {
    ...(collection && { collection }),
    ...(collections?.length && { collections }),
    embedding: embedding || null,
  };
}

export function lookupAlphaDetail(invoke, id, embedding, collection, collections) {
  return invoke(detailCommand, { query: { id, ...lookupOptions(embedding, collection, collections) } });
}

export function lookupAlphaDetails(invoke, ids, embedding, collection, collections) {
  return ids.length === 0 ? Promise.resolve([]) : invoke(detailCommand, {
    query: { ids, ...lookupOptions(embedding, collection, collections) },
  });
}

export async function lookupAnalysisRows(invoke, rowsById, embedding, collections) {
  const groups = new Map();
  for (const [id, row] of rowsById) {
    const source = alphaCollection(row);
    if (!groups.has(source)) groups.set(source, []);
    groups.get(source).push(id);
  }
  // Known row sources take precedence. Native applies its fallback order to unresolved IDs.
  const results = await Promise.all(Array.from(groups, ([collection, ids]) =>
    lookupAlphaDetails(invoke, ids, embedding, collection, collections)));
  return new Map(results.flat().map(row => [row.id, row]));
}

// The chart cache itself is store-owned and survives tab remounts. Track its
// provenance with the same lifetime without changing the cache's public shape.
const pnlSourcesByCache = new WeakMap();
export function pnlSourcesFor(cache) {
  if (!pnlSourcesByCache.has(cache)) pnlSourcesByCache.set(cache, new Map());
  return pnlSourcesByCache.get(cache);
}
