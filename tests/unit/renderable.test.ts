import { expect, test } from "@playwright/test";
import {
  addComponent,
  addEntity,
  createWorld,
  removeComponent,
  removeEntity,
} from "bitecs";
import { Hidden, MeshRef, Renderable } from "src/components/components";
import { createGameWorldContext } from "src/context";
import { MeshEnum, setMesh } from "src/scene/resources/mesh";
import { createAnimalMeshResource } from "src/scene/resources/meshes/animal";
import {
  getMeshInstance,
  registerMeshInstanceFactory,
  resetMeshInstances,
} from "src/scene/resources/meshInstances";
import { hiddenInitSystem } from "src/scene/systems/init/hidden";
import { initRenderables } from "src/scene/systems/init/renderable";
import { createAnimal } from "src/world/factories/animal";
import * as THREE from "three";

test.describe("renderable", () => {
  test.beforeEach(() => {
    resetMeshInstances();
    registerMeshInstanceFactory(MeshEnum.Animal, createAnimalMeshResource);
  });

  test("keeps a shared mesh in the scene while another entity references it", () => {
    const world = createWorld(createGameWorldContext());
    const scene = new THREE.Scene();
    initRenderables(world, scene);

    const sharedMesh = new THREE.Mesh();
    setMesh(MeshEnum.Terrain, sharedMesh);

    const first$ = addEntity(world);
    addComponent(world, first$, MeshRef);
    MeshRef.ref[first$] = MeshEnum.Terrain;
    addComponent(world, first$, Renderable);

    const second$ = addEntity(world);
    addComponent(world, second$, MeshRef);
    MeshRef.ref[second$] = MeshEnum.Terrain;
    addComponent(world, second$, Renderable);

    expect(scene.children).toContain(sharedMesh);

    // Removing one owner must not detach the mesh the other still uses.
    removeEntity(world, first$);
    expect(scene.children).toContain(sharedMesh);

    // The last owner detaches it.
    removeEntity(world, second$);
    expect(scene.children).not.toContain(sharedMesh);
  });

  test("hides a per-entity instance without touching the shared mesh", () => {
    const world = createWorld(createGameWorldContext());
    const scene = new THREE.Scene();
    initRenderables(world, scene);
    hiddenInitSystem(world, scene);

    const animal$ = createAnimal(world, 0, 0.5, 0);
    const instance = getMeshInstance(animal$);
    if (instance === undefined) {
      throw new Error("animal has no mesh instance");
    }

    addComponent(world, animal$, Hidden);
    expect(instance.visible).toBe(false);

    removeComponent(world, animal$, Hidden);
    expect(instance.visible).toBe(true);
  });
});
