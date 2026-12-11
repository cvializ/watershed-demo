import * as THREE from "three";
import { createWorld } from "bitecs";

import { createGameWorldContext } from "@/context";
import { MeshEnum, setMesh } from "@/scene/resources/mesh";
import {
  createTerrainStateManager,
  type TerrainStateManager,
} from "@/terrain/TerrainStateManager";

import { test } from "./clientTestUtils.ts";

// What the scene's Save Game / Load Game buttons do to the terrain, run against a stand-in mesh instead of the
// scene. The buttons ultimately only move position data around: `saveTerrainGeometryState` copies a geometry's
// `position` (and `uv`) attribute, and `restoreTerrainGeometryState` writes a saved copy back. Neither needs a
// renderer, WebGL, or the real terrain - `getMesh`/`setMesh` just hand back whatever `THREE.Object3D` is registered
// under an id - so this registers a small plane and checks the round trip directly. That is what fits the project's
// one-second budget: booting the scene spends more than that compiling shaders and filling height fields before the
// Save / Load buttons are even clickable.
//
// A plane is the fixture for the same reason the real terrain is a rotated plane. A `PlaneGeometry` starts flat (all
// z = 0), so setting vertices to known depths and reading them back is unambiguous: a restored depth that still
// matches the eroded one is proof nothing was restored, not that rounding hid it. Vertices 0, 1 and 2 fill the
// interleaved xyz array at indices 2, 5 and 8, so comparing those three indices covers three distinct vertices and
// catches a restore that landed one vertex's data on its neighbour.

/** The three vertices this file lowers, and the array indices where their z values live. */
const ERODED_VERTICES = [0, 1, 2];
const ERODED_Z_INDICES = [2, 5, 8];

/** How far below its saved height each eroded vertex is pushed, and the tolerance used to call that "restored". */
const EROSION_DEPTH = 5;
const RESTORE_TOLERANCE = 0.5;

/** Where each of the three vertices stands before erosion, so a round trip never compares all-zeros to all-zeros. */
const POST_HEIGHTS = [-1, 2, -3.5];

/** The xyz values of the first three vertices, flattened into one array (indices 2, 5, 8 are their z values). */
const positionSnapshot = (mesh: THREE.Mesh): number[] => {
  const attribute = mesh.geometry.attributes.position;
  return ERODED_VERTICES.flatMap((vertex) => [
    attribute.getX(vertex),
    attribute.getY(vertex),
    attribute.getZ(vertex),
  ]);
};

/** Set the first three vertices to `POST_HEIGHTS` and return where they now stand. */
const postTerrain = (mesh: THREE.Mesh): number[] => {
  const attribute = mesh.geometry.attributes.position;
  ERODED_VERTICES.forEach((vertex, index) => {
    attribute.setZ(vertex, POST_HEIGHTS[index]);
  });
  attribute.needsUpdate = true;
  return positionSnapshot(mesh);
};

/** Push each of the first three vertices down by `EROSION_DEPTH`, simulating erosion a load has to undo. */
const erodeTerrain = (mesh: THREE.Mesh): number[] => {
  const attribute = mesh.geometry.attributes.position;
  ERODED_VERTICES.forEach((vertex) => {
    attribute.setZ(vertex, attribute.getZ(vertex) - EROSION_DEPTH);
  });
  attribute.needsUpdate = true;
  return positionSnapshot(mesh);
};

/** Whether the array really dropped by a full erosion depth at the given indices (a guard against a vacuous test). */
const reallyEroded = (
  erodedSnapshot: number[],
  postedSnapshot: number[],
): boolean =>
  ERODED_Z_INDICES.every(
    (index) =>
      postedSnapshot[index] - erodedSnapshot[index] >=
      EROSION_DEPTH - RESTORE_TOLERANCE,
  );

/** Whether every given index in `restored` is back within tolerance of where `posted` left it. */
const restoredTo = (
  restoredSnapshot: number[],
  postedSnapshot: number[],
): boolean =>
  ERODED_Z_INDICES.every(
    (index) =>
      Math.abs(restoredSnapshot[index] - postedSnapshot[index]) <=
      RESTORE_TOLERANCE,
  );

const assert = (condition: boolean, message: string): void => {
  if (!condition) {
    throw new Error(message);
  }
};

/** A small plane registered as the terrain, plus the state manager the UI's buttons would drive. */
const createFixture = (): {
  manager: TerrainStateManager;
  mesh: THREE.Mesh;
} => {
  const geometry = new THREE.PlaneGeometry(20, 20, 8, 8);
  const world = createWorld(createGameWorldContext());
  const terrainMesh = new THREE.Mesh(
    geometry,
    new THREE.MeshBasicMaterial({ color: 0x3b82f6 }),
  );
  terrainMesh.rotation.x = -Math.PI / 2;

  // Register a wireframe overlay that shares the terrain's geometry, exactly as the scene does, so the restore path
  // that touches both meshes takes its "same geometry" short circuit rather than hitting a missing-resource throw.
  const wireframeOverlay = new THREE.Mesh(
    geometry,
    new THREE.MeshBasicMaterial({ wireframe: true }),
  );
  wireframeOverlay.rotation.x = -Math.PI / 2;

  setMesh(MeshEnum.Terrain, terrainMesh);
  setMesh(MeshEnum.TerrainWireframeOverlay, wireframeOverlay);

  const manager = createTerrainStateManager(world);
  manager.clearUndoStack();
  return { manager, mesh: terrainMesh };
};

// Scenarios that actually finished. A throw inside one skips its increment, so the marker the Playwright spec waits
// for is evidence of work rather than of a statement having executed.
let completedScenarios = 0;
const SCENARIO_COUNT = 3;

await test("a checkpointed terrain comes back after erosion", async () => {
  const { manager, mesh } = createFixture();

  const posted = postTerrain(mesh);
  const checkpoint = manager.createCheckpoint();
  if (!checkpoint) {
    throw new Error(
      "createCheckpoint returned nothing, so there is no snapshot to restore",
    );
  }

  const erodedState = erodeTerrain(mesh);
  assert(
    reallyEroded(erodedState, posted),
    "the terrain was not eroded, so the round trip below proves nothing",
  );

  const restored = manager.restoreFromCheckpoint(checkpoint);
  assert(
    restored,
    "restoreFromCheckpoint reported failure, so the snapshot was not applied",
  );

  const restoredState = positionSnapshot(mesh);
  assert(
    restoredTo(restoredState, posted),
    "the terrain is still eroded, so the checkpoint was not restored",
  );

  completedScenarios += 1;
});

await test("an undoeable save comes back after erosion", async () => {
  const { manager, mesh } = createFixture();

  const posted = postTerrain(mesh);
  const saved = manager.save();
  assert(
    saved && manager.getUndoStackSize() === 1,
    "save did not push a snapshot onto the undo stack",
  );

  const erodedState = erodeTerrain(mesh);
  assert(
    reallyEroded(erodedState, posted),
    "the terrain was not eroded, so the round trip below proves nothing",
  );

  const undid = manager.undo();
  assert(undid, "undo reported failure, so there was no snapshot to pop");

  const restoredState = positionSnapshot(mesh);
  assert(
    restoredTo(restoredState, posted),
    "the terrain is still eroded, so the undo stack was not applied",
  );
  assert(
    manager.getUndoStackSize() === 0,
    "undo did not pop the snapshot it restored",
  );

  completedScenarios += 1;
});

await test("a checkpoint survives erosion that happens after it was taken", async () => {
  const { manager, mesh } = createFixture();

  const posted = postTerrain(mesh);
  const checkpoint = manager.createCheckpoint();
  if (!checkpoint) {
    throw new Error(
      "createCheckpoint returned nothing, so there is no snapshot to check",
    );
  }

  // Erode after the snapshot, then confirm the snapshot itself is a deep copy: if `cloneTerrainGeometryState` were
  // shallow, this erosion would leak into `checkpoint.positions` and this assertion would fail even though the
  // geometry is fine - the exact bug a "restore nothing" snapshot produces.
  erodeTerrain(mesh);
  assert(
    !restoredTo(positionSnapshot(mesh), posted),
    "the terrain was not eroded after the checkpoint, so the clone check is vacuous",
  );
  // `checkpoint.positions` holds the same interleaved layout as `positionSnapshot`, so indices 2, 5 and 8 are still
  // the three vertices' z values - and a correct deep copy still reports them back at their post heights.
  assert(
    restoredTo(Array.from(checkpoint.positions), posted),
    "the checkpoint's clone changed when the terrain eroded after it was taken",
  );

  completedScenarios += 1;
});

assert(
  completedScenarios === SCENARIO_COUNT,
  `only ${String(completedScenarios)} of ${String(SCENARIO_COUNT)} terrain save/load scenarios completed`,
);

document.body.dataset.terrainSaveLoadTestsComplete = String(completedScenarios);
