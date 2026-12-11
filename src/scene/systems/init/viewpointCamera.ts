import { observe, onRemove } from "bitecs";

import type { SceneInitSystem } from "@/scene/types";

import { Viewpoint } from "@/components/components";
import { removeViewpointCamera } from "@/scene/resources/viewpoint";
import { logger } from "@/utils/logger";

/**
 * Forget a viewpoint's first-person camera when its entity is removed.
 *
 * The camera cache lives outside the ECS (it holds a Three.js object, which is
 * not serializable), so without this observer a recycled entity id would be
 * handed the removed viewpoint's camera.
 */
export const viewpointCameraInitSystem: SceneInitSystem = (world): void => {
  logger.info("[viewpoint-camera:init]");

  observe(world, onRemove(Viewpoint), (entity$) => {
    logger.debug("[viewpoint-camera:remove]");
    removeViewpointCamera(entity$);
  });
};
