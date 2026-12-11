import type { OrbitControls } from "three/addons/controls/OrbitControls.js";
import type { WebGLRenderer } from "three";

import type { GameWorldContext } from "@/context";
import type { GameClock } from "@/core/GameClock";
import type { CloudSphereSystem } from "@/gpu/waterFlowSimulation/createCloudSphereSystem";
import type { WaterFlowVisualization } from "@/gpu/waterFlowSimulation/createGpuWaterFlowSimulation";
import type { OrganicMatterDepositor } from "@/scene/resources/organicMatterDeposition";
import type { SurfaceMaterialTexture } from "@/scene/resources/textures/surfaceMaterial";
import type { SurfaceEvolution } from "@/terrain/surfaceEvolution";
import type { TerrainPaintingManager } from "@/terrain/TerrainPaintingManager";
import type { TerrainStateManager } from "@/terrain/TerrainStateManager";
import type { WatershedHighlightManager } from "@/terrain/WatershedHighlightManager";

/**
 * The non-serializable things a running game needs: the renderer, the camera
 * controls and keyboard flight, the water simulation and the terrain managers.
 *
 * They used to live in module-level singletons, so a system's correctness
 * depended on the order its resources happened to be created in and tests had
 * to reach back into those modules to publish a texture or a depositor before a
 * system could work. They now hang on the world they belong to: a system reads
 * what it needs from the `world` it was handed, and a test builds the world's
 * resources explicitly.
 *
 * The holder is attached to the world under a symbol, so `JSON.stringify` (the
 * save path) ignores it and `Object.assign` (the load path) cannot clobber it -
 * a saved context is exactly the serializable fields it always was.
 */
export type GameResources = {
  renderer: WebGLRenderer | null;
  controls: OrbitControls | null;
  waterSimulation: WaterFlowVisualization | null;
  cloudSphereSystem: CloudSphereSystem | null;
  surfaceEvolution: SurfaceEvolution | null;
  gameClock: GameClock | null;
  organicMatterDepositor: OrganicMatterDepositor | null;
  surfaceMaterialTexture: SurfaceMaterialTexture | null;
  terrainStateManager: TerrainStateManager | null;
  terrainPaintingManager: TerrainPaintingManager | null;
  watershedHighlightManager: WatershedHighlightManager | null;
  serializer:
    | ((selectedEntities?: readonly number[]) => ArrayBuffer | undefined)
    | null;
};

/** A fresh, empty resource holder: every resource is absent until something publishes it. */
export const createGameResources = (): GameResources => ({
  renderer: null,
  controls: null,
  waterSimulation: null,
  cloudSphereSystem: null,
  surfaceEvolution: null,
  gameClock: null,
  organicMatterDepositor: null,
  surfaceMaterialTexture: null,
  terrainStateManager: null,
  terrainPaintingManager: null,
  watershedHighlightManager: null,
  serializer: null,
});

const resourcesSymbol = Symbol("demoviz.resources");

/** A world carrying its resource holder. The property is non-enumerable, hence invisible to JSON. */
export type WorldWithResources = GameWorldContext & {
  [resourcesSymbol]: GameResources;
};

/**
 * The world's resource holder, created on first use. Lazy creation is what lets
 * a system or a test read the holder without a separate setup step: it is
 * always there, with absent resources left null for the caller to guard.
 */
export const getGameResources = (world: GameWorldContext): GameResources => {
  const holder = world as WorldWithResources;
  const existing = holder[resourcesSymbol];

  if (existing !== undefined) {
    return existing;
  }

  const created = createGameResources();
  Object.defineProperty(world, resourcesSymbol, {
    value: created,
    enumerable: false,
    writable: false,
    configurable: false,
  });

  return created;
};

/** The world's running water simulation, or null before it is created. */
export const getWaterSimulation = (
  world: GameWorldContext,
): WaterFlowVisualization | null => getGameResources(world).waterSimulation;

/** The world's cloud sphere system, or null before it is created. */
export const getCloudSphereSystem = (
  world: GameWorldContext,
): CloudSphereSystem | null => getGameResources(world).cloudSphereSystem;

/** The world's surface evolution runner, or null before it is created. */
export const getSurfaceEvolution = (
  world: GameWorldContext,
): SurfaceEvolution | null => getGameResources(world).surfaceEvolution;
