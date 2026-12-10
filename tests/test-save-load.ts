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

// What the scene's Save Game / Load Game buttons do, with the scene left in the editor.
//
// The buttons call nothing but `saveToWorldStorage` and `loadFromWorldStorage`, and those two functions move only
// two things around: the byte packet bitecs's snapshot serializer writes for the world's components, and a JSON
// copy of the world context. Neither needs WebGL, a terrain mesh, or even a renderer - `storage.ts` skips the GPU
// and terrain checkpoints when there is no renderer to take them from, and skips the camera restore when there are
// no controls - so this file builds a two-cow world out of the components the game really saves and checks the
// round trip directly. That is what fits the project's one-second budget: booting the scene spends more than that
// compiling shaders and filling height fields before the buttons are even clickable.
//
// A cow is the fixture for the same reason the game uses one. `Animal` is a tag (no value, so only `hasComponent`
// proves it came back), `Name` is a `str` component, and `Position`/`Velocity` are `f32`s, so one entity covers all
// three component shapes the serializer knows about, and two of them catch entity ids recycling into each other's
// data - what a stale serializer or a half-reset world produces. Two cycles matter for the same reason: the button
// sequence saves twice, and only the second snapshot can tell a deserializer left pointing at the first.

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
  /** The label the inspector shows, held in the `str` component `Name`. */
  name: string;
  /** Where the cow stands, and how it drifts while the simulation runs. */
  position: Vec3;
  velocity: Vec3;
};

/** A cow plus the entity that holds it, since a snapshot has to restore the identity as well as the data. */
type CowRecord = {
  entity$: number;
  state: CowState;
};

/** Dolly on the west pasture, Bessie on the east, each drifting along the creek. */
const DOLLY_ON_POST: CowState = {
  isAnimal: true,
  name: "Dolly",
  position: { x: -12.5, y: 1.25, z: 44.125 },
  velocity: { x: 0.25, y: 0, z: -0.5 },
};

const BESSIE_ON_POST: CowState = {
  isAnimal: true,
  name: "Bessie",
  position: { x: 20.75, y: 0.5, z: -33.25 },
  velocity: { x: -1, y: 0, z: 0.125 },
};

/**
 * Where the two cows end up if the snapshot is ignored, and where they go after that. Every coordinate here is a
 * long way from any post, so a state still matching one of these after a load is evidence that nothing was
 * restored rather than that something was: none of these is close enough to a post for rounding to explain it.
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
const DOLLY_ELSEWHERE: CowState = {
  isAnimal: true,
  name: "Dolly (elsewhere)",
  position: { x: 60.5, y: 3.5, z: -80.125 },
  velocity: { x: 0.125, y: 0, z: 0.125 },
};

const BESSIE_ELSEWHERE: CowState = {
  isAnimal: true,
  name: "Bessie (elsewhere)",
  position: { x: -60.75, y: 8.25, z: 80.375 },
  velocity: { x: -0.125, y: 0, z: -0.125 },
};

/** The herd, per scenario: on its posts, a day's walk off them, and a day's walk somewhere else. */
const ON_POST: readonly CowState[] = [DOLLY_ON_POST, BESSIE_ON_POST];
const WANDERED: readonly CowState[] = [DOLLY_WANDERED, BESSIE_WANDERED];
const ELSEWHERE: readonly CowState[] = [DOLLY_ELSEWHERE, BESSIE_ELSEWHERE];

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
 * idempotent, so one function covers the first posting and the moves a load has to undo, and every value is written
 * from `state` rather than assumed to be there already.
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

/** Post one cow and return the record of where it ended up, so a record is what the world holds, not what this file hopes. */
const createCow = (
  world: World<GameWorldContext>,
  state: CowState,
): CowRecord => {
  const entity$ = addEntity(world);
  postCow(world, entity$, state);
  return { entity$, state };
};

/** The whole herd, one entity per state in `states`. */
const createHerd = (
  world: World<GameWorldContext>,
  states: readonly CowState[],
): CowRecord[] => states.map((state) => createCow(world, state));

/** Move the whole herd, so each scenario's "and then they wander off" is one line. */
const moveHerd = (
  world: World<GameWorldContext>,
  herd: readonly CowRecord[],
  states: readonly CowState[],
): void => {
  herd.forEach((record, index) => {
    postCow(world, record.entity$, states[index]);
  });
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
 * Whether every cow is where `states` puts it, cow for cow against the herd built from those states. Comparing each
 * cow with its own record is what catches a restoration that put Dolly's data on Bessie's entity, or lost one of
 * them, rather than one that merely got the numbers right somewhere in the world.
 */
const herdIsAt = (
  world: World<GameWorldContext>,
  herd: readonly CowRecord[],
  states: readonly CowState[],
): boolean =>
  herd.length === states.length &&
  herd.every((record, index) =>
    sameCowState(stateOf(world, record), states[index]),
  );

const herdEntity$ = (world: World<GameWorldContext>): readonly number[] =>
  getAllEntities(world);

await test("a saved herd comes back to its posts", async () => {
  const world = createFixtureWorld();
  const herd = createHerd(world, ON_POST);

  // The clock rides in the JSON side of the snapshot rather than in component bytes, so it gets checked here too:
  // a farm restored to the wrong time of day is a farm with the wrong shadows.
  world.gameTime = SAVED_GAME_TIME;

  await saveToWorldStorage(world);

  // Move the herd and advance the clock, then prove both really moved: without this the comparisons below could
  // pass while nothing had changed at all, which would make the whole suite vacuous.
  moveHerd(world, herd, WANDERED);
  world.gameTime = LATER_GAME_TIME;

  assert(
    herdIsAt(world, herd, WANDERED),
    "the herd did not move off its posts, so the round trip below proves nothing",
  );

  await loadFromWorldStorage(world);

  assert(
    herdIsAt(world, herd, ON_POST),
    "the herd is still where it wandered to, so the snapshot was not applied",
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
  // Load resets the world before deserializing, so the herd has to land back on the same two entities: if the
  // snapshot's ids came back mapped onto new ones, every entity the UI still pointed at would be stale.
  assert(
    herdEntity$(world).join(",") === herd.map((record) => record.entity$).join(","),
    "the herd came back on different entities than the ones that were saved",
  );

  completedScenarios += 1;
});

await test("the second save in a save/load/save/load sequence is the one that loads", async () => {
  const world = createFixtureWorld();
  const herd = createHerd(world, ON_POST);

  // The sequence the buttons invite: save, load, save, load.
  await saveToWorldStorage(world);
  await loadFromWorldStorage(world);

  assert(
    herdIsAt(world, herd, ON_POST),
    "the first load did not put the herd back on its posts",
  );

  // Move the herd, save that, move it again, and load: the second snapshot has to win, and the herd must not be
  // back on its posts, which is what a serializer stuck on the first snapshot would produce.
  moveHerd(world, herd, WANDERED);
  await saveToWorldStorage(world);
  moveHerd(world, herd, ELSEWHERE);

  await loadFromWorldStorage(world);

  assert(
    herdIsAt(world, herd, WANDERED),
    "the second load restored something other than the second snapshot",
  );

  completedScenarios += 1;
});

await test("clearing the save really clears it, and saving again works", async () => {
  const world = createFixtureWorld();
  const herd = createHerd(world, ON_POST);

  await saveToWorldStorage(world);
  // The third button, checked from both sides: with nothing stored there is nothing to restore, and a save after
  // the clear has to rebuild the slot rather than find it gone.
  clearWorldStorage();

  moveHerd(world, herd, WANDERED);

  await loadFromWorldStorage(world);

  assert(
    herdIsAt(world, herd, WANDERED),
    "the herd came back from a save that had been cleared",
  );

  // Put the herd back on its posts, save that over the cleared slot, move it again, and load.
  moveHerd(world, herd, ON_POST);
  await saveToWorldStorage(world);
  moveHerd(world, herd, ELSEWHERE);

  await loadFromWorldStorage(world);

  assert(
    herdIsAt(world, herd, ON_POST),
    "saving after a clear did not rebuild a loadable snapshot",
  );

  completedScenarios += 1;
});

assert(
  completedScenarios === SCENARIO_COUNT,
  `only ${String(completedScenarios)} of ${String(SCENARIO_COUNT)} save/load scenarios completed`,
);

document.body.dataset.saveLoadTestsComplete = String(completedScenarios);
