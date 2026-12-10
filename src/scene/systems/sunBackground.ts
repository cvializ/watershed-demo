import * as THREE from "three";

import type { GameWorldContext } from "@/context";
import type { SceneSystem } from "@/scene/types";

import { MeshEnum, getMesh } from "@/scene/resources/mesh";
import { STARFIELD_RADIUS } from "@/scene/resources/meshes/starfield";
import { GeneralObjectEnum } from "@/scene/resources/object";
import { getObject } from "@/scene/resources/objectCache";

// Daytime colours (sun above horizon) and nighttime colours (sun below),
// hoisted out of the per-frame path so the system does not allocate colours
// every frame.
const DAY_SKY_COLOR = new THREE.Color("#87CEEB"); // Sky blue
const DAY_AMBIENT_LIGHT = 0.6;
const NIGHT_SKY_COLOR = new THREE.Color("#0a0a2e"); // Deep dark blue
const NIGHT_AMBIENT_LIGHT = 0.1;

// Scratch colour reused each frame for the interpolated sky.
const skyColor = new THREE.Color();

// The scene keeps the same ambient light for its life, so resolve it once.
let ambientLight: THREE.AmbientLight | null = null;

/**
 * Updates the sun angle based on elapsed time
 */
const updateSunAngle = (world: GameWorldContext, dt: number): void => {
  world.sunAngle += world.sunSpeed * dt;

  // Keep angle within 0 to 2π range, counting each full rotation as a day.
  // Use floor division so even a huge delta (or a raised sun speed) cannot
  // skip a day the way a single subtraction would.
  if (world.sunAngle >= Math.PI * 2) {
    const completedRotations = Math.floor(world.sunAngle / (Math.PI * 2));
    world.sunAngle -= completedRotations * Math.PI * 2;
    world.dayCount += completedRotations;
  }

  // Orbit on the star sphere itself, so the sun stays at the same radius as
  // the stars and appears to travel across the star field rather than in
  // front of it.
  const radius = STARFIELD_RADIUS; // Distance from origin
  const inclination = Math.PI / 4; // 45 degrees - goes above and below terrain
  world.sunPosition.x = radius * Math.cos(world.sunAngle);
  world.sunPosition.y =
    radius * Math.sin(world.sunAngle) * Math.sin(inclination);
  world.sunPosition.z =
    radius * Math.sin(world.sunAngle) * Math.cos(inclination);
};

/**
 * Updates the sun's position in an orbit around the origin with inclination
 */
const updateSunPosition = (world: GameWorldContext): void => {
  const sunLight = getObject(
    GeneralObjectEnum.SunLight,
  ) as THREE.DirectionalLight;
  if (!sunLight) {
    return;
  }

  const { x, y, z } = world.sunPosition;
  // Update sun position - this is where the shadow camera will be placed
  sunLight.position.set(x, y, z);

  // Update sun sphere to follow the light
  const sunSphere = getMesh(MeshEnum.SunSphere) as THREE.Mesh;
  if (sunSphere) {
    sunSphere.position.set(x, y, z);
  }

  // Point the sun light toward the center of the terrain (0, 0, 0)
  // This sets the direction of the parallel light rays
  sunLight.lookAt(0, 0, 0);

  // Update shadow camera to follow the light
  const shadowCamera = sunLight.shadow.camera as THREE.OrthographicCamera;
  if (shadowCamera) {
    // Position the shadow camera at the light's position
    shadowCamera.position.copy(sunLight.position);

    // Look at the same target as the light (origin)
    shadowCamera.lookAt(0, 0, 0);

    // Update the projection matrix
    shadowCamera.updateProjectionMatrix();
  }
};

/**
 * Changes the scene background color based on sun position
 * Daytime colors when sun is above horizon (y > 0)
 * Nighttime colors when sun is below horizon (y <= 0)
 */
const updateBackground = (
  world: GameWorldContext,
  scene: THREE.Scene,
): void => {
  const position = world.sunPosition;
  // Interpolate colors based on sun height for smooth transition. Normalise
  // against the orbit radius (the sun now rides the star sphere), so the
  // blend keeps the same timing as it ages through the sky.
  const sunHeight = Math.max(0, position.y) / STARFIELD_RADIUS; // Normalize to 0-1 range
  const blend = Math.pow(sunHeight, 0.5); // Ease in for more dramatic transition

  // Interpolate between night and day colours into the scratch colour rather
  // than allocating a fresh one each frame.
  skyColor.lerpColors(NIGHT_SKY_COLOR, DAY_SKY_COLOR, blend);
  const ambientIntensity =
    NIGHT_AMBIENT_LIGHT + (DAY_AMBIENT_LIGHT - NIGHT_AMBIENT_LIGHT) * blend;

  scene.background = skyColor;

  // Resolve the ambient light once; the scene keeps the same one for its life.
  if (!ambientLight) {
    for (const child of scene.children) {
      if (child instanceof THREE.AmbientLight) {
        ambientLight = child;
        break;
      }
    }
  }
  if (ambientLight) {
    ambientLight.intensity = ambientIntensity;
  }
};

/**
 * Updates sun angle, position, and background color based on time of day
 */
export const sunBackgroundSystem: SceneSystem = (world, scene, dt): void => {
  // Skip updates when game is paused
  if (world.isPaused) {
    return;
  }

  updateSunAngle(world, dt);

  updateSunPosition(world);

  updateBackground(world, scene);
};
