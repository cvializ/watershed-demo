import type { SceneSystem } from "@/scene/types";

import { MeshRef, Position } from "@/components/components";
import { resolveEntityMesh } from "@/scene/resources/meshInstances";
import { logger } from "@/utils/logger";
import { getQuery } from "@/utils/queryCache";

const POSITION_MESH_TERMS = [Position, MeshRef];

export const positionSystem: SceneSystem = (world) => {
  const meshes$ = getQuery(world, POSITION_MESH_TERMS).dense;
  for (const entity$ of meshes$) {
    const meshId = MeshRef.ref[entity$];
    if (!meshId) {
      logger.error(`entity ${entity$} MeshRef not found in world`);
      continue;
    }
    const mesh = resolveEntityMesh(entity$, meshId);
    if (!mesh) {
      logger.error(`mesh with id ${meshId} not found in scene`);
      continue;
    }

    mesh.position.set(
      Position.x[entity$],
      Position.y[entity$],
      Position.z[entity$],
    );
  }
};
