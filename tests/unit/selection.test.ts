import { expect, test } from "@playwright/test";
import {
  addComponent,
  addEntity,
  createWorld,
  hasComponent,
  query,
  removeComponent,
} from "bitecs";
import {
  Animal,
  MeshRef,
  Position,
  Renderable,
  Selected,
} from "src/components/components";
import { createGameWorldContext } from "src/context";
import { pickEntityAt } from "src/renderer/systems/init/selection";
import { MeshEnum, setMesh } from "src/scene/resources/mesh";
import { GeneralObjectEnum } from "src/scene/resources/object";
import { setObject } from "src/scene/resources/objectCache";
import { createAnimal } from "src/world/factories/animal";
import * as THREE from "three";

// The selection system is event-driven (canvas right-click), so these tests
// validate the component contract it relies on: addComponent/removeComponent
// on the Selected tag drives which entity is selected, and the systems
// switch selection by clearing the previous Selected before tagging the next.
test("Selected tag can be toggled on a renderable entity", () => {
  const world = createWorld(createGameWorldContext());

  const animal$ = createAnimal(world, 1, 2, 3);
  expect(query(world, [Renderable])).toContain(animal$);

  addComponent(world, animal$, Selected);
  expect(query(world, [Selected])).toContain(animal$);
  expect(hasComponent(world, animal$, Selected)).toBe(true);

  removeComponent(world, animal$, Selected);
  expect(query(world, [Selected])).not.toContain(animal$);
  expect(hasComponent(world, animal$, Selected)).toBe(false);
});

test("only one Selected entity at a time via clear-then-add", () => {
  const world = createWorld(createGameWorldContext());

  const first = createAnimal(world, -3, 0.5, -3);
  const second = createAnimal(world, 3, 0.5, 3);

  addComponent(world, first, Selected);
  expect(query(world, [Selected]).length).toBe(1);

  // Switching to second: clear first, then add second.
  removeComponent(world, first, Selected);
  addComponent(world, second, Selected);

  expect(query(world, [Selected])).toEqual([second]);
  expect(query(world, [Animal, Selected])).toEqual([second]);
});

test("deselection leaves no Selected entity", () => {
  const world = createWorld(createGameWorldContext());
  const animal$ = createAnimal(world, 0, 0.5, 0);

  addComponent(world, animal$, Selected);

  removeComponent(world, animal$, Selected);

  expect(query(world, [Selected])).not.toContain(animal$);

  // Component data of an entity stays readable regardless of selection.
  expect(Position.y[animal$]).toBe(0.5);
});

/** Add an entity whose mesh comes from the shared cache for `meshId`. */
const addSharedMeshEntity = (
  world: Parameters<typeof pickEntityAt>[0],
  meshId: MeshEnum,
): number => {
  const entity$ = addEntity(world);
  addComponent(world, entity$, MeshRef);
  MeshRef.ref[entity$] = meshId;
  addComponent(world, entity$, Renderable);
  return entity$;
};

test("pickEntityAt picks the nearest renderable entity, skipping hidden ones", () => {
  const world = createWorld(createGameWorldContext());

  const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 1000);
  camera.position.set(0, 0, 5);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  setObject(GeneralObjectEnum.Camera, camera);

  const nearMesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
  nearMesh.position.set(0, 0, 0);
  nearMesh.updateMatrixWorld();
  setMesh(MeshEnum.Terrain, nearMesh);

  const farMesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
  farMesh.position.set(0, 0, -3);
  farMesh.updateMatrixWorld();
  setMesh(MeshEnum.SunSphere, farMesh);

  const near$ = addSharedMeshEntity(world, MeshEnum.Terrain);
  const far$ = addSharedMeshEntity(world, MeshEnum.SunSphere);

  // A ray straight ahead hits the near box first.
  expect(pickEntityAt(world, new THREE.Vector2(0, 0))).toBe(near$);

  // Hiding the near entity leaves the far one under the same ray.
  nearMesh.visible = false;
  expect(pickEntityAt(world, new THREE.Vector2(0, 0))).toBe(far$);
});
