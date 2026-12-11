import { observe, onAdd, onRemove } from "bitecs";

import type { SceneInitSystem } from "@/scene/types";

import { Hidden, MeshRef } from "@/components/components";
import { resolveEntityMesh } from "@/scene/resources/meshInstances";
import { logger } from "@/utils/logger";

const hideSystem: SceneInitSystem = (world) => {
  observe(world, onAdd(Hidden, MeshRef), (entity$) => {
    logger.debug("hidden");
    const meshId = MeshRef.ref[entity$];
    if (!meshId) {
      logger.error(`entity ${entity$} MeshRef not found in world`);
      return;
    }
    // Resolve the entity's own instance for per-entity mesh types, so hiding
    // one entity does not toggle the shared mesh the others use.
    const mesh = resolveEntityMesh(entity$, meshId);
    if (!mesh) {
      logger.error(`mesh with name ${meshId} not found in scene`);
      return;
    }
    mesh.visible = false;
  });
};

const showSystem: SceneInitSystem = (world) => {
  observe(world, onRemove(Hidden, MeshRef), (entity$) => {
    const meshId = MeshRef.ref[entity$];
    if (!meshId) {
      logger.error(`entity ${entity$} MeshRef not found in world`);
      return;
    }
    const mesh = resolveEntityMesh(entity$, meshId);
    if (!mesh) {
      logger.error(`mesh with name ${meshId} not found in scene`);
      return;
    }
    mesh.visible = true;
  });
};

export const hiddenInitSystem: SceneInitSystem = (world, scene) => {
  hideSystem(world, scene);
  showSystem(world, scene);
};
