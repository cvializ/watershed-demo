import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";

import type { GameWorldContext } from "@/context";
import { getGameResources } from "@/resources";

export const getControls = (world: GameWorldContext): OrbitControls | null =>
  getGameResources(world).controls;

export const updateControls = (
  world: GameWorldContext,
  dt: number,
): void => {
  const controls = getControls(world);
  if (!controls) {
    return;
  }
  controls.update(dt);
};

/**
 * Create the OrbitControls resource for a world and store it on that world's
 * resources. Idempotent: a second call hands back the controls already created.
 */
export const createCameraControlsResource = (
  world: GameWorldContext,
  camera: THREE.Camera,
  domElement: HTMLElement,
): OrbitControls => {
  const resources = getGameResources(world);
  if (resources.controls) {
    return resources.controls;
  }

  const controls = new OrbitControls(camera, domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.05;
  // Keep the camera still by default; keyboard/mouse input owns the view.
  controls.autoRotate = false;
  controls.autoRotateSpeed = 2.0;
  controls.target.set(0, 0, 0);

  // Limits shared by mouse wheel and the Z/X keyboard zoom: OrbitControls applies
  // them to `camera.zoom` inside update(), so both input paths agree.
  controls.minZoom = 1;
  controls.maxZoom = 8;

  // Keep F/R tilt above the horizon (the terrain plane is at y = 0) and away from
  // the poles, where panning and orbiting degenerate.
  controls.minPolarAngle = 0.1;
  controls.maxPolarAngle = Math.PI / 2 - 0.05;

  // Disable right-click rotation to allow terrain painting
  controls.enableRotate = false;

  resources.controls = controls;

  return controls;
};

export const disposeCameraControls = (world: GameWorldContext): void => {
  const resources = getGameResources(world);
  const controls = resources.controls;
  if (!controls) {
    return;
  }

  controls.disconnect();
  controls.dispose();
  resources.controls = null;
};
