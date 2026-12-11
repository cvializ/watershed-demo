import * as THREE from "three";

import type { RendererSystem } from "@/renderer/types";

import { getCloudSphereSystem } from "@/resources";
import { getMesh, MeshEnum } from "@/scene/resources/mesh";
import { logger } from "@/utils/logger";

/**
 * Draw the volumetric cloud spheres and push the weather colour into their
 * material. Runs after the uniform sync, which sets the cloud compute shader's
 * weather for the next pass; the sphere itself samples the cloud shadow texture
 * the terrain geometry pass committed, so its colour and its motion are both
 * up to date this frame.
 */
export const cloudSystem: RendererSystem = (
  world,
  scene,
  _renderer,
  dt,
) => {
  // Skip updates when game is paused
  if (world.isPaused) {
    return;
  }

  const cloudSphereSystem = getCloudSphereSystem(world);
  if (!cloudSphereSystem) {
    return;
  }

  const camera = scene.children.find(
    (c: THREE.Object3D) => (c as THREE.Camera).isCamera,
  ) as THREE.Camera;
  if (!camera) {
    logger.warn("Camera not found for clouds");
    return;
  }

  cloudSphereSystem.update(camera, dt);

  // Push weather color into the visualization shader
  cloudSphereSystem.setWeather({
    cloudColorR: world.cloudColorR,
    cloudColorG: world.cloudColorG,
    cloudColorB: world.cloudColorB,
  });

  // Add cloud sphere mesh to scene if not already added
  const cloudMesh = getMesh(MeshEnum.CloudMesh);

  // Check if mesh is already in scene by checking its parent
  if (!cloudMesh.parent) {
    logger.info("Adding volumetric clouds to scene");
    cloudMesh.name = "volumetric-clouds";
    scene.add(cloudMesh);
  }
};
