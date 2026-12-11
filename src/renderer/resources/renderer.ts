import * as THREE from "three";

import type { GameWorldContext } from "@/context";

import { getGameResources } from "@/resources";

export const createRendererResource = (
  world: GameWorldContext,
): THREE.WebGLRenderer => {
  // Enable WebGL 2.0 for barycentric coordinates support
  const renderer = new THREE.WebGLRenderer({
    antialias: true,
    powerPreference: "high-performance", // Prefer WebGL 2.0
  });
  renderer.setSize(innerWidth, innerHeight);
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  document.getElementById("app")!.appendChild(renderer.domElement);

  getGameResources(world).renderer = renderer;

  return renderer;
};

/** Get the world's renderer instance, or null before it is created. */
export const getRenderer = (
  world: GameWorldContext,
): THREE.WebGLRenderer | null => getGameResources(world).renderer;
