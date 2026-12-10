import {
  addComponent,
  addEntity,
  createWorld,
  getAllEntities,
  hasComponent,
  type World,
} from "bitecs";

import {
  Animal,
  Name,
  Position,
  Velocity,
} from "@/components/components";
import { createGameWorldContext, type GameWorldContext } from "@/context";
import {
  clearWorldStorage,
  initSerializers,
  loadFromWorldStorage,
  saveToWorldStorage,
} from "@/storage";

import { test } from "./clientTestUtils.ts";

// What the Save Game / Load Game buttons do, with the scene left in the editor.
//
// The buttons only ever call `saveToWorldStorage` and `loadFromWorldStorage`, and those two functions only move two
// things around: the byte packet the bitecs snapshot serializer writes for the world's components, and a JSON copy
// of the world context. Neither needs WebGL, a terrain mesh or even a renderer (`storage.ts` skips the GPU and
// terrain checkpoints when there is no renderer to take them from), so this file builds a two-cow world out of the
// components the game really uses and checks the round trip directly. That keeps the whole suite inside the
// project's one-second budget, which a full scene boot never fits into: the scene spends longer than that
// compiling shaders and filling height fields before the buttons are even clickable.
//
// A cow is the fixture for the same reason the game uses one. `Animal` is a tag (no value, so only
// `hasComponent` proves it came back), `Name` is a `str` component, and `Position`/`Velocity` are `f32`s - so a
// single entity covers all three component shapes the serializer knows about, and two of them catch entity ids
// recycling into each other's data, which is what a stale serializer or a half-reset world produces.

/** An x/y/z triple, so the comparisons below read as one thing per coordinate. */
type Vec3 = {
  x: number;
  y: number;
  z: number;
};

/** Everything about one cow that a snapshot has to carry. */
type CowState = {
  /** Whether the entity is still tagged `Animal`, which no component value records. */
  isAnimal: boolean;
  /** Label the inspector shows, stored in the `str` component `Name`. */
  name: string;
  /** Where the cow stands, and how it drifts while the simulation runs. */
  position: Vec3;
  velocity: Vec3;
};

/** A cow together with the entity that holds it, since the snapshot has to restore the identity too. */
type CowRecord = {
  entity$: number;
  state: CowState;
};

/** Dolly on the west pasture, Bessie on the east, each drifting along the creek. */
const DOLLY: CowState = {
  isAnimal: true,
  name: "Dolly",
  position: { x: -12.5, y: 1.25, z: 44.125 },
  velocity: { x: 0.25, y: 0, z: -0.5 },
};

const BESSIE: CowState = {
  isAnimal: true,
  name: "Bessie",
  position: { x: 20.75, y: 0.5, z: -33.25 },
  velocity: { x: -1, y: 0, z: 0.125 },
};

/**
 * Where the two cows end up if the snapshot is ignored, and where they go after that. Both are a long way from any
 * post, so a state that matches one of them after a load is evidence nothing was restored rather than that
 * something was: these are not close enough to the posts for rounding to explain a match.
 */
const DOLLY_WANDERED: CowState = {
  isAnimal: true,
  name: "Dolly (moved)",
  position: { x: -112.5, y: 24.5, z: 144.125 },
  velocity: { x: -3.5, y: 2.25, z: 5.125 },
};

const BESSIE_WANDERED: CowState = {
  isAnimal: true,
  name: "Bessie (moved)",
  position: { x: 120.75, y: -20.5, z: -133.25 },
  velocity: { x: 4.5, y: 1.5, z: -2.375 },
};

/** And off again, so a second cycle cannot pass by restoring the first snapshot twice. */
const DOLLY_MOVED_AGAIN: CowState = {
  isAnimal: true,
  name: "Dolly (elsewhere)",
  position: { x: 60.5, y: 3.5, z: -80.125 },
  velocity: { x: 0.125, y: 0, z: 0.125 },
};

const BESSIE_MOVED_AGAIN: CowState = {
  isAnimal: true,
  name: "Bessie (elsewhere)",
  position: { x: -60.75, y: 8.25, z: 80.375 },
  velocity: { x: -0.125, y: 0, z: -0.125 },
};

/** The clock this fixture saves with, and the later time it rewinds to before loading. */
const SAVED_GAME_TIME = 137.5;
const LATER_GAME_TIME = 999;

const assert = (condition: boolean, message: string): void => {
  if (!condition) {
    throw new Error(message);
  }
};

// Scenarios that actually finished. A throw inside one of them skips its increment, so the marker the Playwright
// spec waits for is evidence of work rather than of a statement having executed.
let completedScenarios = 0;
const SCENARIO_COUNT = 3;

const sameVec3 = (a: Vec3, b: Vec3): boolean =>
  a.x === b.x && a.y === b.y && a.z === b.z;

const sameCowState = (a: CowState, b: CowState): boolean =>
  a.isAnimal === b.isAnimal &&
  a.name === b.name &&
  sameVec3(a.position, b.position) &&
  sameVec3(a.velocity, b.velocity);

/** A world holding the game's context but no scene, and the serializers the UI's buttons would use. */
const createFixtureWorld = (): World<GameWorldContext> => {
  const world = createWorld(createGameWorldContext());
  // The UI calls this once at boot, before any save; the snapshot serializer is unusable without it.
  initSerializers(world);
  return world;
};

/**
 * Post a cow as `state` describes. Used both to create the herd and to move it afterwards: `addComponent` is
 * idempotent, so one function covers the first posting and the moves the load has to undo, and every value is
 * written from `state` rather than assumed to be there already.
 */
const postCow = (
  world: World<GameWorldContext>,
  entity$: number,
  state: CowState,
): void => {
  addComponent(world, entity$, Animal);
  addComponent(world, entity$, Name);
  addComponent(world, entity$, Position);
  addComponent(world, entity$, Velocity);

  Position.x[entity$] = state.position.x;
  Position.y[entity$] = state.position.y;
  Position.z[entity$] = state.position.z;
  Velocity.x[entity$] = state.velocity.x;
  Velocity.y[entity$] = state.velocity.y;
  Velocity.z[entity$] = state.velocity.z;
  Name.value[entity$] = state.name;
};

/** Post a fresh cow and return the entity it lives on, so a record is what the world holds, not what this file hopes. */
const createCow = (
  world: World<GameWorldContext>,
  state: CowState,
): number => {
  const entity$ = addEntity(world);
  postCow(world, entity$, state);
  return entity$;
};

/** Read a cow's state back out of the component stores, which is the only evidence a restoration is worth. */
const stateOf = (
  world: World<GameWorldContext>,
  record: CowRecord,
): CowState => ({
  isAnimal: hasComponent(world, record.entity$, Animal),
  name: Name.value[record.entity$],
  position: {
    x: Position.x[record.entity$],
    y: Position.y[record.entity$],
    z: Position.z[record.entity$],
  },
  velocity: {
    x: Velocity.x[record.entity$],
    y: Velocity.y[record.entity$],
    z: Velocity.z[record.entity$],
  },
});

/**
 * The whole herd's state, keyed by the entities it was posted on, and compared against the records the snapshot was
 * taken from - so a restoration that put Dolly's data on Bessie's entity, or invented a third animal, fails.
 */
const herdIsAsExpected = (
  world: World<GameWorldContext>,
  herd: readonly CowRecord[],
  expected: readonly CowRecord[],
): boolean => {
  if (getAllEntities(world).length !== expected.length) {
    return false;
  }

  return expected.every((record) =>
    sameCowState(stateOf(world, record), record.state),
  );
};

await test("a saved herd comes back to its posts", async () => {
  const world = createFixtureWorld();
  const herd: CowRecord[] = [
    { entity$: createCow(world, DOLLY), state: DOLLY },
    { entity$: createCow(world, BESSIE), state: BESSIE },
  ];

  // The clock rides along in the JSON side of the snapshot rather than in component bytes, so it gets checked
  // here too: a farm restored to the wrong time of day is a farm with the wrong shadows.
  world.gameTime = SAVED_GAME_TIME;

  await saveToWorldStorage(world);

  // Move the herd and rewind the clock, then prove both actually moved: without this the comparisons below could
  // pass while nothing at all had changed, which would make the whole suite vacuous.
  herd.forEach((record, index) => {
    postCow(
      world,
      record.entity$,
      index === 0 ? DOLLY_WANDERED : BESSIE_WANDERED,
    );
  });
  world.gameTime = LATER_GAME_TIME;

  assert(
    herdIsAsExpected(world, herd, [
      { entity$: herd[0].entity$, state: DOLLY_WANDERED },
      { entity$: herd[1].entity$, state: BESSIE_WANDERED },
    ]),
    "the herd did not move off its posts, so the round trip below proves nothing",
  );
  assert(
    world.gameTime === LATER_GAME_TIME,
    "the clock never moved, so restoring it would prove nothing",
  );

  await loadFromWorldStorage(world);

  assert(
    herdIsAsExpected(world, herd, herd),
    "the herd is still where it wandered to: the snapshot was not applied",
  );
  assert(
    world.gameTime === SAVED_GAME_TIME,
    `the clock reads ${String(world.gameTime)} instead of the saved ${String(
      SAVED_GAME_TIME,
    )}`,
  );
  assert(
    herd.every((record) => hasComponent(world, record.entity$, Animal)),
    "the herd came back without its Animal tags, which are all a tag component records",
  );
  // Load resets the world before deserializing, so the herd must land back on the same two entities: if the
  // snapshot's ids came back mapped onto new ones, every entity the UI still points at would be stale.
  assert(
    getAllEntities(world).join(",") === herd.map((record) => record.entity$).join(","),
    "the herd came back on different entities than the ones that were saved",
  );

  completedScenarios += 1;
});

await test("the second save in a save/load/save/load sequence is the one that loads", async () => {
  const world = createFixtureWorld();
  const herd: CowRecord[] = [
    { entity$: createCow(world, DOLLY), state: DOLLY },
    { entity$: createCow(world, BESSIE), state: BESSIE },
  ];

  // The button sequence the UI offers: save, load, save, load. Two cycles matter more than one, because a
  // serializer or deserializer left pointing at the first snapshot shows up only on the second.
  await saveToWorldStorage(world);
  await loadFromWorldStorage(world);

  assert(
    herdIsAsExpected(world, herd, herd),
    "the first load did not put the herd back on its posts",
  );

  // Move the herd, save that, move it again, and load: the second snapshot has to win.
  herd.forEach((record, index) => {
    postCow(
      world,
      record.entity$,
      index === 0 ? DOLLY_WANDERED : BESSIE_WANDERED,
    );
  });
  await saveToWorldStorage(world);

  herd.forEach((record, index) => {
    postCow(
      world,
      record.entity$,
      index === 0 ? DOLLY_MOVED_AGAIN : BESSIE_MOVED_AGAIN,
    );
  });

  await loadFromWorldStorage(world);

  assert(
    herdIsAsExpected(world, herd, [
      { entity$: herd[0].entity$, state: DOLLY_WANDERED },
      { entity$: herd[1].entity$, state: BESSIE_WANDERED },
    ]),
    "the second load restored something other than the second snapshot",
  );

  completedScenarios += 1;
});

await test("clearing the save really clears it, and saving again works", async () => {
  const world = createFixtureWorld();
  const herd: CowRecord[] = [
    { entity$: createCow(world, DOLLY), state: DOLLY },
    { entity$: createCow(world, BESSIE), state: BESSIE },
  ];

  await saveToWorldStorage(world);
  // The UI's third button, which the sequence below checks from both sides: with nothing stored, loading has
  // nothing to restore, and a save after the clear has to rebuild the slot rather than find it gone.
  clearWorldStorage();

  herd.forEach((record, index) => {
    postCow(
      world,
      record.entity$,
      index === 0 ? DOLLY_WANDERED : BESSIE_WANDERED,
    );
  });

  await loadFromWorldStorage(world);

  assert(
    herdIsAsExpected(world, herd, [
      { entity$: herd[0].entity$, state: DOLLY_WANDERED },
      { entity$: herd[1].entity$, state: BESSIE_WANDERED },
    ]),
    "the herd came back from a save that had been cleared",
  );

  // Put the herd back on its posts, save that over the cleared slot, move it again, and load.
  herd.forEach((record, index) => {
    postCow(world, record.entity$, index === 0 ? DOLLY : BESSIE);
  });
  await saveToWorldStorage(world);

  herd.forEach((record, index) => {
    postCow(
      world,
      record.entity$,
      index === 0 ? DOLLY_MOVED_AGAIN : BESSIE_MOVED_AGAIN,
    );
  });

  await loadFromWorldStorage(world);

  assert(
    herdIsAsExpected(world, herd, herd),
    "saving after a clear did not rebuild a loadable snapshot",
  );

  completedScenarios += 1;
});

assert(
  completedScenarios === SCENARIO_COUNT,
  `only ${String(completedScenarios)} of ${String(SCENARIO_COUNT)} save/load scenarios completed`,
);

document.body.dataset.saveLoadTestsComplete = String(completedScenarios);
