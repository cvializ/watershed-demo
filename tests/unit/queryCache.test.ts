import { expect, test } from "@playwright/test";
import {
  addComponent,
  addEntity,
  createWorld,
  removeComponent,
  resetWorld,
} from "bitecs";
import { Position } from "src/components/components";
import { createGameWorldContext } from "src/context";
import { getQuery, resetQueryCache } from "src/utils/queryCache";

// Module-scope terms, so the cache keys on one stable array per call site.
const POSITION_TERMS = [Position];

test.describe("queryCache", () => {
  test("hands back one registered query for a world", () => {
    const world = createWorld(createGameWorldContext());
    const entity$ = addEntity(world);
    addComponent(world, entity$, Position);

    const first = getQuery(world, POSITION_TERMS);
    expect(getQuery(world, POSITION_TERMS)).toBe(first);
    expect(Array.from(first.dense)).toContain(entity$);
  });

  test("a cached query tracks entities added and removed later", () => {
    const world = createWorld(createGameWorldContext());

    const entity$ = addEntity(world);
    addComponent(world, entity$, Position);
    expect(Array.from(getQuery(world, POSITION_TERMS).dense)).toContain(
      entity$,
    );

    removeComponent(world, entity$, Position);
    // getQuery commits the deferred removal before the dense set is read.
    expect(Array.from(getQuery(world, POSITION_TERMS).dense)).not.toContain(
      entity$,
    );
  });

  test("resetQueryCache re-registers after a world reset", () => {
    const world = createWorld(createGameWorldContext());
    const before = getQuery(world, POSITION_TERMS);
    const beforeReset$ = addEntity(world);
    addComponent(world, beforeReset$, Position);

    // resetWorld drops bitecs's own query registry; the cached query would
    // otherwise keep handing back its pre-reset dense set.
    resetWorld(world);
    resetQueryCache();

    const after = getQuery(world, POSITION_TERMS);
    expect(after).not.toBe(before);

    const afterReset$ = addEntity(world);
    addComponent(world, afterReset$, Position);
    expect(Array.from(after.dense)).toContain(afterReset$);
  });
});
