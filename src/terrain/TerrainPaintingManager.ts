import * as THREE from "three";

import type { GameWorldContext } from "@/context";
import type { TerrainHeightEditor } from "@/gpu/waterFlowSimulation/variables/createTerrainHeightEditing";
import type { SurfaceMaterialType } from "@/scene/resources/textures/surfaceMaterial";
import type { TerrainPainter } from "@/terrain/paintTerrain";

import { getGameResources } from "@/resources";
import {
  cloneTerrainGeometryState,
  restoreTerrainGeometryState,
  saveTerrainGeometryState,
  type TerrainGeometryState,
} from "@/scene/resources/meshes/terrainGeometryState";
import {
  createTerrainPaintingSystem,
  type TerrainPaintingSystem,
} from "@/terrain/systems/terrainPaintingSystem";

/**
 * Centralized terrain painting manager.
 * Coordinates between React UI state and the painting system.
 */
export type TerrainPaintingManager = {
  /** Get the terrain painter instance */
  getTerrainPainter: () => TerrainPainter | null;

  /** Get the painting system instance */
  getPaintingSystem: () => TerrainPaintingSystem | null;

  /** Initialize the painting system with required dependencies */
  initialize: (params: {
    terrainPainter: TerrainPainter;
    terrainHeightEditor: TerrainHeightEditor | null;
    camera: THREE.Camera;
    terrainMesh: THREE.Mesh;
  }) => void;

  /** Update from React UI state */
  updateFromUI: (params: {
    enabled: boolean;
    brushMaterial: SurfaceMaterialType;
    brushRadius: number;
  }) => void;

  /** Update in game loop */
  update: () => void;

  /** Get the material type under current cursor position */
  getMaterialUnderCursor: () => string | null;

  /** Save current terrain geometry state for undo/restore */
  saveTerrainState: () => TerrainGeometryState | null;

  /** Restore terrain geometry from saved state */
  restoreTerrainState: (state: TerrainGeometryState) => void;

  /** Undo last terrain modification by restoring previous state */
  undo: () => boolean;
};

const MAX_UNDO_STACK_SIZE = 10;

/**
 * Get the world's terrain painting manager, or null before it is created.
 */
export const getTerrainPaintingManager = (
  world: GameWorldContext,
): TerrainPaintingManager | null =>
  getGameResources(world).terrainPaintingManager;

/**
 * Create and initialize the world's terrain painting manager. Idempotent: a
 * second call hands back the manager already created for that world.
 *
 * The manager used to be a module singleton that coordinated React UI and the
 * painting system across whichever world happened to be running; it now lives
 * on the world it paints, so a load that rebuilds the simulation cannot leave
 * the previous manager's painter or undo stack behind.
 */
export const createTerrainPaintingManager = (
  world: GameWorldContext,
): TerrainPaintingManager => {
  const resources = getGameResources(world);
  if (resources.terrainPaintingManager) {
    return resources.terrainPaintingManager;
  }

  let terrainPainterInstance: TerrainPainter | null = null;
  let paintingSystemInstance: TerrainPaintingSystem | null = null;
  let undoStack: TerrainGeometryState[] = [];

  // Create painting system with default config
  paintingSystemInstance = createTerrainPaintingSystem({
    enabled: true,
    brushMaterial: "bareDirt",
    brushRadius: 2.0,
  });

  const manager: TerrainPaintingManager = {
    getTerrainPainter: () => terrainPainterInstance,

    getPaintingSystem: () => paintingSystemInstance,

    initialize: ({
      terrainPainter,
      terrainHeightEditor,
      camera,
      terrainMesh,
    }: {
      terrainPainter: TerrainPainter;
      terrainHeightEditor: TerrainHeightEditor | null;
      camera: THREE.Camera;
      terrainMesh: THREE.Mesh;
    }) => {
      // Use the passed terrain painter directly
      terrainPainterInstance = terrainPainter;

      // Set up painting system
      if (paintingSystemInstance) {
        if (terrainPainterInstance) {
          paintingSystemInstance.setTerrainPainter(terrainPainterInstance);
        }
        paintingSystemInstance.setTerrainHeightEditor(terrainHeightEditor);
        paintingSystemInstance.setCamera(camera);
        paintingSystemInstance.setTerrainMesh(terrainMesh);
      }
    },

    updateFromUI: ({
      enabled,
      brushMaterial,
      brushRadius,
    }: {
      enabled: boolean;
      brushMaterial: SurfaceMaterialType;
      brushRadius: number;
    }) => {
      if (paintingSystemInstance) {
        paintingSystemInstance.updateConfig({
          enabled,
          brushMaterial,
          brushRadius,
        });
      }
    },

    update: () => {
      if (paintingSystemInstance) {
        paintingSystemInstance.update();
      }
    },

    getMaterialUnderCursor: (): string | null => {
      if (!paintingSystemInstance) return null;
      const material = paintingSystemInstance.getMaterialUnderCursor();
      if (!material) return null;
      // Format material name for display (capitalize first letter)
      return material.charAt(0).toUpperCase() + material.slice(1);
    },

    saveTerrainState: (): TerrainGeometryState | null => {
      const state = saveTerrainGeometryState();
      if (state) {
        // Clone and push to undo stack
        const clonedState = cloneTerrainGeometryState(state);
        undoStack.push(clonedState);

        // Limit stack size
        if (undoStack.length > MAX_UNDO_STACK_SIZE) {
          undoStack.shift();
        }

        return state;
      }
      return null;
    },

    restoreTerrainState: (state: TerrainGeometryState): void => {
      restoreTerrainGeometryState(state);
    },

    undo: (): boolean => {
      if (undoStack.length === 0) {
        return false;
      }

      const previousState = undoStack.pop();
      if (previousState) {
        restoreTerrainGeometryState(previousState);
        return true;
      }

      return false;
    },
  };

  resources.terrainPaintingManager = manager;

  return manager;
};
