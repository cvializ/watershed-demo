import type { SceneSystem } from "@/scene/types";

import { MaterialRef, Terrain } from "@/components/components";
import { MaterialEnum } from "@/scene/resources/material";
import { getMesh, MeshEnum } from "@/scene/resources/mesh";
import { logger } from "@/utils/logger";
import { getQuery } from "@/utils/queryCache";

const TERRAIN_TERMS = [Terrain];

/**
 * Get the expected material ID for a given visualization mode
 */
const getCurrentMaterial = (mode: number): MaterialEnum => {
  switch (mode) {
    case 0:
      return MaterialEnum.HeightVisualization;
    case 1:
      return MaterialEnum.Slope;
    case 2:
      return MaterialEnum.Normal;
    case 3:
      return MaterialEnum.Default;
    case 4:
    case 5:
    case 7:
      return MaterialEnum.WaterFlow;
    case 6:
      return MaterialEnum.TestingSimulation;
    case 8:
      return MaterialEnum.Reflections;
    default:
      // Default to WaterFlow for unknown modes
      return MaterialEnum.WaterFlow;
  }
};

export const visualizationSystem: SceneSystem = (world, _scene, _dt) => {
  // Get current visualization mode
  const vizMode =
    world.visualizationMode !== undefined ? world.visualizationMode : 4; // Default to Water Flow

  // Handle downslope arrows visibility
  if (vizMode === 3) {
    // Show downslope arrows when in Downslope mode
    const arrows = getMesh(MeshEnum.DownslopeArrows);
    if (arrows && arrows.visible !== undefined) {
      arrows.visible = true;
    }
  } else {
    // Hide downslope arrows in other modes
    const arrows = getMesh(MeshEnum.DownslopeArrows);
    if (arrows && arrows.visible !== undefined) {
      arrows.visible = false;
    }
  }

  // Query for the terrain entity; skip the frame if it is not there yet.
  const terrain$ = getQuery(world, TERRAIN_TERMS).dense[0];
  if (!terrain$) {
    logger.warn("[visualization:skip] no terrain entity found");
    return;
  }

  // Check if material needs to be updated by comparing current material with expected
  const currentMaterialId = getCurrentMaterial(vizMode);
  const nextMaterialId = MaterialRef.ref[terrain$];

  // Update if mode changed OR material doesn't match expected
  const shouldUpdate =
    world.lastVizMode !== vizMode || nextMaterialId !== currentMaterialId;

  if (shouldUpdate) {
    world.lastVizMode = vizMode;
    logger.info(
      `[visualization:switch] lastVizMode ${world.lastVizMode}, currentMaterialId ${nextMaterialId} expected ${currentMaterialId}`,
    );

    logger.info("terrain set to viz mode");
    switch (vizMode) {
      case 0:
        // Height-based visualization
        MaterialRef.ref[terrain$] = MaterialEnum.HeightVisualization;
        break;
      case 1:
        // Slope-based visualization
        MaterialRef.ref[terrain$] = MaterialEnum.Slope;
        break;
      case 2:
        // Normal material for verification
        MaterialRef.ref[terrain$] = MaterialEnum.Normal;
        break;
      case 3:
        // Downslope arrows - use default material but show arrows
        MaterialRef.ref[terrain$] = MaterialEnum.Default;
        break;
      case 4:
      case 5:
        // Water flow visualization (both modes use same material)
        MaterialRef.ref[terrain$] = MaterialEnum.WaterFlow;
        break;
      case 7:
        // Water quality: the water flow material again, with its substance overlay switched on by the
        // simulation system rather than a separate material
        MaterialRef.ref[terrain$] = MaterialEnum.WaterFlow;
        break;
      case 6:
        // Testing simulation
        MaterialRef.ref[terrain$] = MaterialEnum.TestingSimulation;
        break;
      case 8:
        // Reflections: water rendered with a mirror-like surface
        MaterialRef.ref[terrain$] = MaterialEnum.Reflections;
        break;
    }
  }
};
