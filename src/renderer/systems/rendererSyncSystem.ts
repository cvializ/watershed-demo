import type { RendererSystem } from "@/renderer/types";

import { updateControls } from "@/renderer/resources/camera";
import { updateKeyboardCamera } from "@/renderer/resources/keyboardCamera";
import { resolveActiveViewpointCamera } from "@/renderer/camera/viewpoint";
import { cloudSystem } from "@/renderer/systems/cloudSystem";
import { terrainGeometrySystem } from "@/renderer/systems/terrainGeometrySystem";
import { uniformSyncSystem } from "@/renderer/systems/uniformSyncSystem";
import { GeneralObjectEnum } from "@/scene/resources/object";
import { getObject } from "@/scene/resources/objectCache";
import { getTerrainPaintingManager } from "@/terrain/TerrainPaintingManager";

export const rendererSyncSystem: RendererSystem = (
  world,
  scene,
  renderer,
  dt,
) => {
  // Simulation pass order, and why it is this order:
  //   1. terrainGeometrySystem runs the GPU simulation and rebuilds the terrain
  //      geometry, committing the frame's height, water and cloud-shadow textures.
  //   2. uniformSyncSystem binds those textures on the visualization materials
  //      and sets the cloud compute weather for the *next* pass, so the sky keeps
  //      easing toward the wind the pane set.
  //   3. cloudSystem draws the cloud spheres from the texture the compute pass
  //      just committed.
  // Each system reads only textures written before it, and writes uniforms the
  // later systems do not read this frame.
  terrainGeometrySystem(world, scene, renderer, dt);
  uniformSyncSystem(world, scene, renderer, dt);
  cloudSystem(world, scene, renderer, dt);

  // Update terrain painting system
  const terrainPaintingManager = getTerrainPaintingManager(world);
  if (terrainPaintingManager) {
    terrainPaintingManager.update();
  }

  // Apply keyboard camera deltas first so they settle inside the same damping
  // step that OrbitControls runs below (auto-rotate, mouse pan, keyboard flight).
  updateKeyboardCamera(dt);

  // Update camera controls (auto-rotate and input handling)
  updateControls(world, dt);

  // Render from the active first-person viewpoint if one is selected, otherwise
  // from the shared overhead orbit camera. Controls only drive the default
  // camera, so an active viewpoint stays exactly where it was placed.
  const camera =
    resolveActiveViewpointCamera(world) ?? getObject(GeneralObjectEnum.Camera);
  renderer.render(scene, camera);
};
