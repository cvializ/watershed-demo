import * as THREE from "three";

import { logger } from "@/utils/logger";

// The scene is created once at boot and needs to be reachable from code that
// does not run inside the system loop, such as the load path in `storage.ts`
// which has to detach the pre-load meshes and re-register the init observers.
let sceneResource: THREE.Scene | null = null;

export const setSceneResource = (scene: THREE.Scene): void => {
  sceneResource = scene;
};

export const getSceneResource = (): THREE.Scene | null => sceneResource;

export const resetSceneResource = (): void => {
  sceneResource = null;
};

export const createSceneResource = () => {
  logger.info("[scene:resource]");

  const scene = new THREE.Scene();
  scene.background = new THREE.Color("#87CEEB"); // Sky blue

  const ambientLight = new THREE.AmbientLight(0xffffff, 0.3);
  scene.add(ambientLight);

  setSceneResource(scene);

  return scene;
};
