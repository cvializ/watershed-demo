import type { SceneSystem } from "@/scene/types";

import { MaterialRef, MeshRef } from "@/components/components";
import { getMaterial } from "@/scene/resources/material";
import { getMesh } from "@/scene/resources/mesh";
import { logger } from "@/utils/logger";
import { getQuery } from "@/utils/queryCache";

const MATERIAL_MESH_TERMS = [MeshRef, MaterialRef];

export const materialSystem: SceneSystem = (world) => {
  // Get all material meshes
  const materialMeshes$ = getQuery(world, MATERIAL_MESH_TERMS).dense;

  for (const mesh$ of materialMeshes$) {
    const meshId = MeshRef.ref[mesh$];
    if (!meshId) {
      logger.error(`entity ${mesh$} MeshRef not found in world`);
      continue;
    }
    const mesh = getMesh(meshId);
    if (!mesh) {
      logger.error(`mesh with id ${meshId} not found in scene`);
      continue;
    }

    const materialId = MaterialRef.ref[mesh$];
    if (!materialId) {
      continue;
    }

    const material = getMaterial(materialId);
    if (mesh.material !== material) {
      logger.info(
        `[material] changing entity ${mesh$} changing to ${materialId}`,
      );
      mesh.material = material;
    }
  }
};
