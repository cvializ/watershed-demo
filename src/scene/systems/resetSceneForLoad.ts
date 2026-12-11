import { getAllEntities, hasComponent } from "bitecs";

import type { GameWorldContext } from "@/context";

import {
  MeshRef,
  ObjectRef,
  Orientation,
  Position,
  Renderable,
  Viewpoint,
} from "@/components/components";
import { getSceneResource } from "@/scene/resources";
import { disposeAllMeshInstances } from "@/scene/resources/meshInstances";
import {
  createFirstPersonCamera,
  getViewpointCamera,
  removeViewpointCamera,
  setViewpointCamera,
} from "@/scene/resources/viewpoint";
import { cameraLookInitSystem } from "@/scene/systems/init/cameraLook";
import { hiddenInitSystem } from "@/scene/systems/init/hidden";
import {
  detachMeshRef,
  detachObjectRef,
  initRenderables,
} from "@/scene/systems/init/renderable";
import { viewpointCameraInitSystem } from "@/scene/systems/init/viewpointCamera";
import { logger } from "@/utils/logger";

/**
 * Detach everything the pre-load world put in the scene.
 *
 * `resetWorld` clears the entity table without running the `onRemove`
 * observers that normally remove meshes, objects and viewpoint cameras, so
 * those have to be detached here while the entities still exist. Without this
 * the old meshes would stay in the scene and recycled entity ids would be
 * handed the previous occupant's cached mesh or camera.
 *
 * Must run before `resetWorld`.
 */
export const detachSceneForLoad = (world: GameWorldContext): void => {
  const scene = getSceneResource();
  if (!scene) {
    return;
  }

  for (const entity$ of getAllEntities(world)) {
    if (
      hasComponent(world, entity$, MeshRef) &&
      hasComponent(world, entity$, Renderable)
    ) {
      detachMeshRef(world, scene, entity$);
    }
    if (
      hasComponent(world, entity$, ObjectRef) &&
      hasComponent(world, entity$, Renderable)
    ) {
      detachObjectRef(scene, entity$);
    }
    if (hasComponent(world, entity$, Viewpoint)) {
      removeViewpointCamera(entity$);
    }
  }

  // Safety net for any instance not attached through `MeshRef` + `Renderable`.
  disposeAllMeshInstances(scene);

  logger.info("[scene:detach-for-load]");
};

/**
 * Re-register the scene init observers after `resetWorld`.
 *
 * `resetWorld` drops bitecs' query registry, so every `observe(...)` the scene
 * init system registered stops firing for the rest of the session. Registering
 * them again before the deserializer adds components is what lets the restored
 * entities build fresh mesh instances.
 *
 * Must run after `resetWorld` and before deserialization.
 */
export const reinitSceneObservers = (world: GameWorldContext): void => {
  const scene = getSceneResource();
  if (!scene) {
    return;
  }

  initRenderables(world, scene);
  hiddenInitSystem(world, scene);
  viewpointCameraInitSystem(world, scene);
  cameraLookInitSystem(world, scene);

  logger.info("[scene:reinit-observers]");
};

/**
 * Rebuild the non-serializable scene objects the deserializer cannot restore.
 *
 * Mesh instances come back automatically through the `onAdd` observer, but a
 * viewpoint's first-person camera is created by its factory rather than by an
 * observer, so a restored viewpoint would have no camera. This gives every
 * restored viewpoint one, placed from the `Position` and `Orientation` the
 * snapshot did carry.
 *
 * Must run after deserialization.
 */
export const restoreSceneInstances = (world: GameWorldContext): void => {
  for (const entity$ of getAllEntities(world)) {
    if (!hasComponent(world, entity$, Viewpoint)) {
      continue;
    }
    if (!hasComponent(world, entity$, Position)) {
      continue;
    }
    if (getViewpointCamera(entity$)) {
      continue;
    }

    const camera = createFirstPersonCamera();
    camera.position.set(
      Position.x[entity$],
      Position.y[entity$],
      Position.z[entity$],
    );
    if (hasComponent(world, entity$, Orientation)) {
      camera.quaternion.set(
        Orientation.x[entity$],
        Orientation.y[entity$],
        Orientation.z[entity$],
        Orientation.w[entity$],
      );
    }
    camera.updateMatrixWorld(true);
    setViewpointCamera(entity$, camera);
  }

  logger.info("[scene:restore-instances]");
};
