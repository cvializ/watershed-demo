import * as THREE from "three";

import type { GameWorldContext } from "@/context";
import type { RendererInitSystem } from "@/renderer/types";
import type { TerrainPainter } from "@/terrain/paintTerrain";

import { createSimulationResource } from "@/renderer/resources/simulation";
import { getGameResources } from "@/resources";
import { MeshEnum, getMesh } from "@/scene/resources/mesh";
import { GeneralObjectEnum } from "@/scene/resources/object";
import { getObject } from "@/scene/resources/objectCache";
import { getSurfaceMaterialTexture } from "@/scene/resources/surfaceMaterialTexture";
import { createTerrainPainterFromSurfaceMaterial } from "@/terrain/paintTerrain";
import { createTerrainPaintingManager } from "@/terrain/TerrainPaintingManager";
import {
  createTerrainStateManager,
  type TerrainStateManager,
} from "@/terrain/TerrainStateManager";
import { logger } from "@/utils/logger";

// Type declarations for window globals used in debugging/testing
declare global {
  interface Window {
    terrainStateManager?: TerrainStateManager;
    getTerrainMesh?: () => THREE.Mesh | null;
  }
}

/**
 * Recreate the GPU simulation with saved state textures (for save/load), and
 * publish the rebuilt simulation, cloud sphere system and surface evolution on
 * the world's resources so the running systems read the new graph.
 */
export const recreateSimulationWithSavedState = (
  world: GameWorldContext,
  renderer: THREE.WebGLRenderer,
  savedTextures: import("@/gpu/waterFlowSimulation/createGpuWaterFlowSimulation").SavedSimulationTextures,
): void => {
  logger.info("[simulation:recreate] Recreating simulation with saved state");

  const previous = getGameResources(world).waterSimulation;
  if (previous) {
    logger.info("[simulation:recreate] Destroying existing simulation");
  }

  // Recreate simulation with saved textures (surface material is handled in createSimulationResource)
  const simulationResource = createSimulationResource(
    world,
    renderer,
    savedTextures,
  );

  const resources = getGameResources(world);
  resources.waterSimulation = simulationResource.waterSimulation;
  resources.cloudSphereSystem = simulationResource.cloudSphereSystem;
  resources.surfaceEvolution = simulationResource.surfaceEvolution;

  // Re-initialize terrain painting with new simulation
  const tm = createTerrainPaintingManager(world);
  createTerrainStateManager(world);

  // createSimulationResource published the rebuilt manager on the world resources
  const surfaceMaterialTexture = getSurfaceMaterialTexture(world);
  if (resources.waterSimulation && surfaceMaterialTexture) {
    const terrainPainter: TerrainPainter =
      createTerrainPainterFromSurfaceMaterial(surfaceMaterialTexture);

    const camera = getObject(GeneralObjectEnum.Camera) as THREE.Camera;
    const terrainMesh = getMesh(MeshEnum.Terrain);

    if (tm && camera && terrainMesh) {
      tm.initialize({
        terrainPainter,
        terrainHeightEditor: resources.waterSimulation.getTerrainHeightEditor(),
        camera,
        terrainMesh,
      });

      const paintingSystem = tm.getPaintingSystem();
      if (paintingSystem) {
        paintingSystem.setSurfaceMaterialTexture(surfaceMaterialTexture);
      }
    }
  }
};

export const simulationInitSystem: RendererInitSystem = (
  world,
  _scene,
  renderer,
) => {
  const simulationResource = createSimulationResource(world, renderer);

  const resources = getGameResources(world);
  resources.waterSimulation = simulationResource.waterSimulation;
  resources.cloudSphereSystem = simulationResource.cloudSphereSystem;
  resources.surfaceEvolution = simulationResource.surfaceEvolution;

  // createSimulationResource publishes the surface material manager on the world
  // resources, so painting affects the SAME texture used by the water simulation
  // and the water-flow visualization material.

  // Initialize terrain painting manager and state manager
  const tm = createTerrainPaintingManager(world);
  const terrainStateManager = createTerrainStateManager(world);

  // Expose for debugging and testing (development only)
  if (typeof window !== "undefined") {
    const win = window as unknown as Record<string, unknown>;
    win.terrainStateManager = terrainStateManager;
    win.getTerrainMesh = () => getMesh(MeshEnum.Terrain);
  }

  // Get required dependencies
  const surfaceMaterialTexture = getSurfaceMaterialTexture(world);
  if (resources.waterSimulation && surfaceMaterialTexture) {
    // Create terrain painter that paints on the shared surface material texture
    const terrainPainter: TerrainPainter =
      createTerrainPainterFromSurfaceMaterial(surfaceMaterialTexture);

    // Use the actual camera from the scene, not a new instance
    const camera = getObject(GeneralObjectEnum.Camera) as THREE.Camera;
    const terrainMesh = getMesh(MeshEnum.Terrain);

    if (tm && camera && terrainMesh) {
      tm.initialize({
        terrainPainter,
        terrainHeightEditor: resources.waterSimulation.getTerrainHeightEditor(),
        camera,
        terrainMesh,
      });

      // Pass surface material texture to painting system for cursor sampling
      const paintingSystem = tm.getPaintingSystem();
      if (paintingSystem) {
        paintingSystem.setSurfaceMaterialTexture(surfaceMaterialTexture);
      }
    }
  }
};
