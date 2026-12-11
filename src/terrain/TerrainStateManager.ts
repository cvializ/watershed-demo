import type { GameWorldContext } from "@/context";

import { getGameResources } from "@/resources";
import {
  cloneTerrainGeometryState,
  restoreTerrainGeometryState,
  saveTerrainGeometryState,
  type TerrainGeometryState,
} from "@/scene/resources/meshes/terrainGeometryState";
import { logger } from "@/utils/logger";

/**
 * Terrain state management for undo/redo and checkpoint functionality.
 * Provides a simple API for saving and restoring terrain geometry state.
 */
export interface TerrainStateManager {
  /** Save current terrain state to the undo stack */
  save: () => boolean;

  /** Undo last modification, restoring previous state */
  undo: () => boolean;

  /** Restore terrain from a specific saved state */
  restore: (state: TerrainGeometryState) => boolean;

  /** Get the current number of states in the undo stack */
  getUndoStackSize: () => number;

  /** Clear all saved states from the undo stack */
  clearUndoStack: () => void;

  /** Create a checkpoint (save state without adding to undo stack) */
  createCheckpoint: () => TerrainGeometryState | null;

  /** Restore from a checkpoint */
  restoreFromCheckpoint: (checkpoint: TerrainGeometryState) => boolean;

  /** Get current terrain state for debugging/verification */
  getCurrentState: () => TerrainGeometryState | null;
}

const MAX_UNDO_STACK_SIZE = 20;

/**
 * Get the world's terrain state manager, or null before it is created.
 */
export const getTerrainStateManager = (
  world: GameWorldContext,
): TerrainStateManager | null => getGameResources(world).terrainStateManager;

/**
 * Create and initialize the world's terrain state manager. Idempotent: a
 * second call hands back the manager already created for that world.
 */
export const createTerrainStateManager = (
  world: GameWorldContext,
): TerrainStateManager => {
  const resources = getGameResources(world);
  if (resources.terrainStateManager) {
    return resources.terrainStateManager;
  }

  // The undo stack and checkpoint belong to this manager, so they no longer
  // outlive the world they describe.
  let undoStack: TerrainGeometryState[] = [];
  let checkpoint: TerrainGeometryState | null = null;

  const manager: TerrainStateManager = {
    save: (): boolean => {
      const state = saveTerrainGeometryState();

      if (state) {
        // Clone and push to undo stack
        const clonedState = cloneTerrainGeometryState(state);
        undoStack.push(clonedState);

        // Limit stack size (FIFO)
        if (undoStack.length > MAX_UNDO_STACK_SIZE) {
          undoStack.shift();
        }

        return true;
      }

      return false;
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

    restore: (state: TerrainGeometryState): boolean => {
      try {
        restoreTerrainGeometryState(state);
        return true;
      } catch (error) {
        logger.error(`[terrain:state] Failed to restore state: ${error}`);
        return false;
      }
    },

    getUndoStackSize: (): number => {
      return undoStack.length;
    },

    clearUndoStack: (): void => {
      // Clear all states from the stack
      undoStack = [];
    },

    createCheckpoint: (): TerrainGeometryState | null => {
      const state = saveTerrainGeometryState();

      if (state) {
        checkpoint = cloneTerrainGeometryState(state);
        return checkpoint;
      }

      return null;
    },

    restoreFromCheckpoint: (checkpointState: TerrainGeometryState): boolean => {
      try {
        restoreTerrainGeometryState(checkpointState);
        return true;
      } catch (error) {
        logger.error(
          `[terrain:state] Failed to restore from checkpoint: ${error}`,
        );
        return false;
      }
    },

    getCurrentState: (): TerrainGeometryState | null => {
      return saveTerrainGeometryState();
    },
  };

  resources.terrainStateManager = manager;

  return manager;
};
