import { expect, test } from "@playwright/test";
import { addComponent, addEntity, createWorld, resetWorld } from "bitecs";
import * as THREE from "three";

import {
  MeshRef,
  Orientation,
  Position,
  Renderable,
  Viewpoint,
} from "src/components/components";
import { createGameWorldContext } from "src/context";
import {
  getSceneResource,
  resetSceneResource,
  setSceneResource,
} from "src/scene/resources";
import { MeshEnum, setMesh } from "src/scene/resources/mesh";
import {
  getMeshInstance,
  registerMeshInstanceFactory,
  resetMeshInstances,
} from "src/scene/resources/meshInstances";
import { createAnimalMeshResource } from "src/scene/resources/meshes/animal";
import {
  getViewpointCamera,
  resetViewpointCameras,
  setViewpointCamera,
} from "src/scene/resources/viewpoint";
import { initRenderables } from "src/scene/systems/init/renderable";
import { viewpointCameraInitSystem } from "src/scene/systems/init/viewpointCamera";
import {
  detachSceneForLoad,
  reinitSceneObservers,
  restoreSceneInstances,
} from "src/scene/systems/resetSceneForLoad";
import { createAnimal } from "src/world/factories/animal";

test.describe("resetSceneForLoad", () => {
  // Playwright reuses a Node worker across test files, so the module-level
  // scene, mesh-instance and camera caches survive between them. Reset them so
  // these tests read the same world they build.
  test.beforeEach(() => {
    resetSceneResource();
    resetMeshInstances();
    resetViewpointCameras();
    registerMeshInstanceFactory(MeshEnum.Animal, createAnimalMeshResource);
  });

  test("detaches the pre-load meshes and cameras, then rebuilds fresh ones", () => {
    const world = createWorld(createGameWorldContext());
    const scene = new THREE.Scene();
    setSceneResource(scene);
    expect(getSceneResource()).toBe(scene);

    initRenderables(world, scene);
    viewpointCameraInitSystem(world, scene);

    // A per-entity animal instance and a shared terrain mesh.
    const animal$ = createAnimal(world, 0, 0.5, 0);
    const animalInstance = getMeshInstance(animal$);
    if (!animalInstance) {
      throw new Error("animal has no mesh instance");
    }
    const sharedMesh = new THREE.Mesh();
    setMesh(MeshEnum.Terrain, sharedMesh);

    const shared$ = addEntity(world);
    addComponent(world, shared$, MeshRef);
    MeshRef.ref[shared$] = MeshEnum.Terrain;
    addComponent(world, shared$, Renderable);

    // A viewpoint with a camera in the per-entity cache.
    const viewpoint$ = addEntity(world);
    addComponent(world, viewpoint$, Viewpoint);
    addComponent(world, viewpoint$, Position);
    Position.x[viewpoint$] = 4;
    Position.y[viewpoint$] = 2;
    Position.z[viewpoint$] = -3;
    addComponent(world, viewpoint$, Orientation);
    Orientation.x[viewpoint$] = 0;
    Orientation.y[viewpoint$] = 0;
    Orientation.z[viewpoint$] = 0;
    Orientation.w[viewpoint$] = 1;
    setViewpointCamera(viewpoint$, new THREE.PerspectiveCamera());

    expect(scene.children).toContain(animalInstance);
    expect(scene.children).toContain(sharedMesh);
    expect(getViewpointCamera(viewpoint$)).toBeDefined();

    detachSceneForLoad(world);

    // The pre-load objects are gone from the scene and from the caches, so a
    // recycled id cannot be handed the previous occupant's mesh or camera.
    expect(scene.children).not.toContain(animalInstance);
    expect(scene.children).not.toContain(sharedMesh);
    expect(getMeshInstance(animal$)).toBeUndefined();
    expect(getViewpointCamera(viewpoint$)).toBeUndefined();

    resetWorld(world);
    reinitSceneObservers(world);

    // Mimic the deserializer re-adding components on the recycled ids.
    const rebuiltAnimal$ = addEntity(world);
    addComponent(world, rebuiltAnimal$, MeshRef);
    MeshRef.ref[rebuiltAnimal$] = MeshEnum.Animal;
    addComponent(world, rebuiltAnimal$, Renderable);

    const rebuiltInstance = getMeshInstance(rebuiltAnimal$);
    if (!rebuiltInstance) {
      throw new Error("rebuilt animal has no mesh instance");
    }
    expect(rebuiltInstance).not.toBe(animalInstance);
    expect(scene.children).toContain(rebuiltInstance);

    const rebuiltViewpoint$ = addEntity(world);
    addComponent(world, rebuiltViewpoint$, Viewpoint);
    addComponent(world, rebuiltViewpoint$, Position);
    Position.x[rebuiltViewpoint$] = 4;
    Position.y[rebuiltViewpoint$] = 2;
    Position.z[rebuiltViewpoint$] = -3;
    addComponent(world, rebuiltViewpoint$, Orientation);
    Orientation.w[rebuiltViewpoint$] = 1;

    restoreSceneInstances(world);

    const rebuiltCamera = getViewpointCamera(rebuiltViewpoint$);
    if (!rebuiltCamera) {
      throw new Error("rebuilt viewpoint has no camera");
    }
    expect(rebuiltCamera.position.x).toBe(4);
    expect(rebuiltCamera.position.y).toBe(2);
    expect(rebuiltCamera.position.z).toBe(-3);
  });

  test("is a no-op when no scene has been created", () => {
    const world = createWorld(createGameWorldContext());
    resetSceneResource();
    expect(getSceneResource()).toBeNull();

    // A world built without a scene (the storage unit fixture) must not throw.
    expect(() => {
      detachSceneForLoad(world);
      resetWorld(world);
      reinitSceneObservers(world);
      restoreSceneInstances(world);
    }).not.toThrow();
  });
});
