import {
  commitRemovals,
  registerQuery,
  type Query,
  type QueryTerm,
  type World,
} from "bitecs";

// Cached queries per world, keyed by the term array a call site passes. The
// array identity is the key, so a call site keeps its terms in a module-scope
// constant instead of building a fresh array every frame.
let queriesByWorld = new WeakMap<World, Map<QueryTerm[], Query>>();

/**
 * Return a query registered once per world and reused across frames.
 *
 * `query(world, terms)` rebuilds a hash string on every call; `registerQuery`
 * registers the terms once, and this cache hands the same `Query` back so a hot
 * system can iterate its dense set without that cost. Deferred removals are
 * committed first, matching what `query()` does before it reads.
 */
export const getQuery = (world: World, terms: QueryTerm[]): Query => {
  commitRemovals(world);

  let termsByQuery = queriesByWorld.get(world);
  if (!termsByQuery) {
    termsByQuery = new Map();
    queriesByWorld.set(world, termsByQuery);
  }

  const cached = termsByQuery.get(terms);
  if (cached) {
    return cached;
  }

  const registered = registerQuery(world, terms);
  termsByQuery.set(terms, registered);
  return registered;
};

/**
 * Drop every cached query.
 *
 * `resetWorld` clears bitecs's own query registry, so a cached `Query` would
 * otherwise keep handing back its pre-reset dense set. Call this whenever a
 * world is reset (see `deserializeWorld`), so the next frame re-registers
 * against the entities the world actually holds.
 */
export const resetQueryCache = (): void => {
  queriesByWorld = new WeakMap();
};
