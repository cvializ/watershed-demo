import { resetWorld } from "bitecs";
import {
  createSnapshotSerializer,
  createSnapshotDeserializer,
} from "bitecs/serialization";
import * as THREE from "three";

import * as Components from "@/components/components";
import { type GameWorldContext } from "@/context";
import {
  saveGPUSimulationState,
  serializeGPUSimulationState,
  deserializeGPUSimulationState,
  createTexturesFromState,
  destroyGpuSimulation,
} from "@/gpu/waterFlowSimulation/saveLoadSimulationState";
import { getControls } from "@/renderer/resources/camera";
import { getRenderer } from "@/renderer/resources/renderer";
import { recreateSimulationWithSavedState } from "@/renderer/systems/init/simulation";
import { getGameResources, getWaterSimulation } from "@/resources";
import {
  detachSceneForLoad,
  reinitSceneObservers,
  restoreSceneInstances,
} from "@/scene/systems/resetSceneForLoad";
import { getMaterial, MaterialEnum } from "@/scene/resources/material";
import { GeneralObjectEnum } from "@/scene/resources/object";
import { getObject } from "@/scene/resources/objectCache";
import { getTexture, setTexture, TextureEnum } from "@/scene/resources/texture";
import { updateTerrainGeometryFromRenderTarget } from "@/scene/systems/updateTerrainGeometry";
import { getTerrainStateManager } from "@/terrain/TerrainStateManager";
import { logger } from "@/utils/logger";
import { getUniforms } from "@/utils/uniformUtils";
import { resetQueryCache } from "@/utils/queryCache";
import {
  arrayBufferToBase64,
  base64ToArrayBuffer,
} from "@/utils/base64";

/**
 * Create a serializer for the ECS world
 */
// `components.ts` exports only component objects (tags, f32/str stores), so
// the snapshot serializer takes every export as-is - no `instanceof Function`
// filter, which would silently drop a component if a helper were ever added.
const components = Object.values(Components);

// TODO: create serializer and deserializer right after world is initialized.
// Initialize serializers on first use (after world is created). The serializer
// hangs on the world's resources so the save path reads the one built for this
// world rather than a module-level function.
export const initSerializers = (world: GameWorldContext) => {
  logger.info("[storage:serializer:init]");

  getGameResources(world).serializer = createSnapshotSerializer(world, components);
};

/** Create a fresh deserializer for deserialization */
const createFreshDeserializer = (world: GameWorldContext) => {
  logger.info("[storage:deserializer:refresh]");
  return createSnapshotDeserializer(world, components);
};

/**
 * Serialize the ECS world state and custom context to strings
 */
const serializeWorld = (
  world: GameWorldContext,
): { ecs: string; context: string } => {
  logger.info("[serialize:start] Starting ECS world serialization");

  // Serialize ECS components to ArrayBuffer (no args = serialize all entities)
  const serializer = getGameResources(world).serializer;
  if (!serializer) {
    logger.error("[serialize:error] Serializer not initialized");
    throw new Error("serializer not initialized");
  }

  const buffer = serializer();
  if (!buffer) {
    logger.error("[serialize:error] Serializer returned empty buffer");
    throw new Error("empty serializer");
  }

  const byteLength = buffer.byteLength;
  logger.info(
    { byteLength },
    "[serialize:ecs-buffer] ECS serialization complete",
  );

  // Convert ArrayBuffer to base64 for in-memory storage
  const ecsSerialized = arrayBufferToBase64(buffer);
  logger.info(
    { base64Length: ecsSerialized.length },
    "[serialize:base64] Converted to base64 string",
  );

  // Serialize custom context to JSON string (world IS the context object)
  const contextSerialized = JSON.stringify(world);
  logger.info(
    { contextLength: contextSerialized.length },
    "[serialize:context] Custom context serialization complete",
  );

  logger.info("[serialize:end] ECS world serialization finished");

  return { ecs: ecsSerialized, context: contextSerialized };
};

/**
 * Deserialize ECS state from base64 string and apply to world
 */
const deserializeWorld = (
  world: GameWorldContext,
  base64String: string,
): void => {
  logger.info("[deserialize:start] Starting ECS world deserialization");

  if (!base64String) {
    logger.warn(
      "[deserialize:skip] No base64 string provided, skipping deserialization",
    );
    return;
  }

  logger.info("[deserialize:base64] Received base64 string");

  // Convert base64 to ArrayBuffer
  const buffer = base64ToArrayBuffer(base64String);
  logger.info("[deserialize:buffer] Converted to ArrayBuffer");

  // Create fresh deserializer after resetWorld to ensure component registration is correct.
  // The original deserializer might have captured stale state from before reset.
  const freshDeserializer = createFreshDeserializer(world);

  // Detach the pre-load scene objects while the entities still exist: resetWorld
  // clears the entity table without running the onRemove observers that normally
  // remove them, so this is the only chance to take the old meshes, objects and
  // viewpoint cameras out of the scene.
  detachSceneForLoad(world);

  // Reset world before deserializing to prevent entity ID recycling issues across save/load cycles.
  resetWorld(world);
  // resetWorld drops bitecs's query registry, so drop our cached queries too;
  // the next frame re-registers them against the deserialized entities.
  resetQueryCache();
  // resetWorld also drops the scene init observers, so register them again: as
  // the deserializer adds components, the restored entities then build fresh
  // mesh instances instead of reusing the pre-load caches.
  reinitSceneObservers(world);

  logger.info("[deserialize:apply] Calling deserializer...");
  // Deserialize into world - this creates new entities with serialized data
  const result = freshDeserializer(buffer); // mutates world

  // Components came back, but the non-serializable scene objects did not:
  // rebuild the viewpoint cameras the deserializer cannot carry.
  restoreSceneInstances(world);
  const idMapSize = (result as Map<number, number> | undefined)
    ? (result as Map<number, number>).size
    : 0;
  logger.info(
    { idMapSize },
    "[deserialize:end] ECS world deserialization complete",
  );
};

/**
 * In-memory storage for game state
 */
type GameStorage = {
  ecs: string;
  context: string;
  terrain?: string; // Optional terrain geometry checkpoint
  gpuSimulation?: string; // Optional GPU simulation state
};

const inMemoryStorage = new Map<string, GameStorage>();

/**
 * Save ECS state and custom context to in-memory storage
 */
export const saveToWorldStorage = async (
  world: GameWorldContext,
  storageKey = "ecs-snapshot",
): Promise<void> => {
  const renderer = getRenderer(world);
  if (!renderer) {
    logger.warn(
      "[storage:save:error] Renderer not available for GPU state saving",
    );
  }
  logger.info(
    { storageKey },
    "[storage:save:start] Starting save to in-memory storage",
  );

  // Save current camera state to context before serialization
  const controls = getControls(world);
  if (controls) {
    world.cameraPosition.x = controls.object.position.x;
    world.cameraPosition.y = controls.object.position.y;
    world.cameraPosition.z = controls.object.position.z;
    world.cameraTarget.x = controls.target.x;
    world.cameraTarget.y = controls.target.y;
    world.cameraTarget.z = controls.target.z;
    const camera = getObject(
      GeneralObjectEnum.Camera,
    ) as THREE.OrthographicCamera;
    if (camera) {
      world.cameraZoom = camera.zoom;
    }
  }

  logger.info("[storage:save:serialize] Serializing world...");
  const serialized = serializeWorld(world);
  if (!serialized.ecs) {
    logger.warn("[storage:save:warn] ECS serialization empty");
  }

  // Save terrain geometry state if available
  const terrainStateManager = getTerrainStateManager(world);
  let terrainCheckpoint: string | null = null;
  if (terrainStateManager) {
    const checkpointState = terrainStateManager.createCheckpoint();
    if (checkpointState) {
      // Log first few position values for debugging
      const samplePositions = Array.from(checkpointState.positions.slice(0, 9));
      logger.info(
        { samplePositions },
        "[storage:save:terrain] Saved terrain geometry checkpoint (first 9 position values)",
      );
      // Store checkpoint state as JSON for persistence
      terrainCheckpoint = JSON.stringify({
        positions: Array.from(checkpointState.positions),
        uv: checkpointState.uv ? Array.from(checkpointState.uv) : null,
      });
    }
  }

  // Save GPU simulation state if available
  let gpuSimulationState: string | null = null;
  const waterSimulation = getWaterSimulation(world);
  if (waterSimulation && renderer) {
    const allVars = waterSimulation.getAllVariables();
    const gpuCompute = waterSimulation.getGpuCompute();

    if (gpuCompute) {
      // Get surface material texture for saving
      const surfaceMaterialTexture = getTexture(TextureEnum.SurfaceMaterialMap);

      const gpuState = saveGPUSimulationState(
        allVars,
        gpuCompute,
        renderer,
        world.gameTime,
        surfaceMaterialTexture, // Pass surface material texture to save
      );
      if (gpuState) {
        // Store GPU state as JSON for persistence. Which fields that comprises - the substance pair included, since
        // half a bacterial census is not a state a player would recognize - is decided by the module that owns the
        // shape, so no field can be written under one spelling and read back under another.
        gpuSimulationState = serializeGPUSimulationState(gpuState);
        logger.info(
          {
            heightMapSize: gpuState.heightMapData
              ? gpuState.heightMapData.length
              : 0,
            waterHeightSize: gpuState.waterHeightData
              ? gpuState.waterHeightData.length
              : 0,
            velocitySize: gpuState.velocityData
              ? gpuState.velocityData.length
              : 0,
            sedimentSize: gpuState.sedimentData
              ? gpuState.sedimentData.length
              : 0,
            cloudsSize: gpuState.cloudsData ? gpuState.cloudsData.length : 0,
            waterQualitySize: gpuState.waterQualityData
              ? gpuState.waterQualityData.length
              : 0,
            terrainQualitySize: gpuState.terrainQualityData
              ? gpuState.terrainQualityData.length
              : 0,
            surfaceMaterialSize: gpuState.surfaceMaterialData
              ? gpuState.surfaceMaterialData.length
              : 0,
            gameTime: gpuState.gameTime,
          },
          "[storage:save:gpu] Saved ALL GPU simulation state including terrain painting",
        );
      }
    }
  }

  logger.info(
    { ecsSize: serialized.ecs.length, contextSize: serialized.context.length },
    "[storage:save:store] Storing to in-memory storage",
  );

  // Store in memory with terrain checkpoint and GPU state if available
  const storageData: GameStorage & {
    terrain?: string;
    gpuSimulation?: string;
  } = {
    ecs: serialized.ecs,
    context: serialized.context,
  };
  if (terrainCheckpoint) {
    storageData.terrain = terrainCheckpoint;
  }
  if (gpuSimulationState) {
    storageData.gpuSimulation = gpuSimulationState;
  }

  inMemoryStorage.set(storageKey, storageData as GameStorage);

  logger.info(
    { storageKey },
    "[storage:save:end] Save to in-memory storage complete",
  );
};

/**
 * Load ECS state and custom context from in-memory storage
 */
export const loadFromWorldStorage = async (
  world: GameWorldContext,
  storageKey = "ecs-snapshot",
): Promise<void> => {
  logger.info(
    { storageKey },
    "[storage:load:start] Starting load from in-memory storage",
  );

  const stored = inMemoryStorage.get(storageKey);

  if (!stored) {
    logger.info(
      "[storage:load:notfound] No saved ECS state found in in-memory storage",
    );
    return;
  }

  const {
    ecs: ecsSerialized,
    context: contextSerialized,
    terrain: terrainCheckpoint,
    gpuSimulation: gpuSimulationState,
  } = stored;

  logger.info(
    { ecsFound: !!ecsSerialized, contextFound: !!contextSerialized },
    "[storage:load:retrieve] Retrieved from in-memory storage",
  );

  if (!ecsSerialized) {
    logger.info(
      "[storage:load:notfound] No saved ECS state found in in-memory storage",
    );
    return;
  }

  // Deserialize custom context from JSON
  if (contextSerialized) {
    try {
      logger.info("[storage:load:context] Deserializing custom context...");
      const deserializedContext = JSON.parse(
        contextSerialized,
      ) as GameWorldContext;
      // Merge with existing context to preserve any runtime properties
      Object.assign(world, deserializedContext);
      logger.info("[storage:load:context] Custom context loaded successfully");
    } catch (error) {
      logger.error(
        { err: error, storageKey },
        "[storage:load:context:error] Failed to deserialize custom context",
      );
    }
  } else {
    logger.warn(
      "[storage:load:context:missing] No context data found in in-memory storage",
    );
  }

  logger.info("[storage:load:ecs] Deserializing ECS world...");
  deserializeWorld(world, ecsSerialized);

  logger.info("[storage:load:camera] Restoring camera state...");

  // Restore camera state after deserialization
  const controls = getControls(world);
  if (controls) {
    controls.object.position.set(
      world.cameraPosition.x,
      world.cameraPosition.y,
      world.cameraPosition.z,
    );
    controls.target.set(
      world.cameraTarget.x,
      world.cameraTarget.y,
      world.cameraTarget.z,
    );
    const camera = getObject(
      GeneralObjectEnum.Camera,
    ) as THREE.OrthographicCamera;
    if (camera) {
      camera.zoom = world.cameraZoom;
      camera.updateProjectionMatrix();
    }
    controls.update();
  }

  // Restore terrain geometry state from checkpoint if available
  const terrainStateManager = getTerrainStateManager(world);
  logger.info(
    {
      hasTerrainManager: !!terrainStateManager,
      hasCheckpoint: !!terrainCheckpoint,
    },
    "[storage:load:terrain] Checking terrain state restoration",
  );
  if (terrainStateManager && terrainCheckpoint) {
    try {
      const checkpointData = JSON.parse(terrainCheckpoint);
      const terrainState = {
        positions: new Float32Array(checkpointData.positions),
        uv: checkpointData.uv ? new Float32Array(checkpointData.uv) : undefined,
      };
      // Log first few values being restored
      const sampleRestored = Array.from(terrainState.positions.slice(0, 9));
      logger.info(
        { sampleRestored },
        "[storage:load:terrain] Restoring terrain from checkpoint (first 9 position values)",
      );
      terrainStateManager.restore(terrainState);
      logger.info(
        "[storage:load:terrain] Terrain geometry restoration complete",
      );
    } catch (error) {
      logger.error(
        { error, terrainCheckpointLength: terrainCheckpoint.length },
        "[storage:load:terrain:error] Failed to restore terrain checkpoint",
      );
    }
  } else {
    logger.warn(
      {
        hasTerrainManager: !!terrainStateManager,
        hasCheckpoint: !!terrainCheckpoint,
      },
      "[storage:load:terrain] Skipping terrain restoration - missing manager or checkpoint",
    );
  }

  // Restore GPU simulation state from checkpoint if available - DESTROY AND RECREATE APPROACH
  logger.info(
    { hasGPUState: !!gpuSimulationState },
    "[storage:load:gpu] Checking GPU simulation state restoration (destroy & recreate)",
  );
  const waterSimulation = getWaterSimulation(world);
  if (waterSimulation && gpuSimulationState) {
    try {
      // One reader for both directions of the format, so a snapshot written before substances existed simply arrives
      // with those compartments as null - which createTexturesFromState then zero fills, exactly what a fresh world
      // would have started with.
      const gpuState = deserializeGPUSimulationState(gpuSimulationState);
      const savedGameTime = gpuState.gameTime;

      // Log first few values being restored
      if (gpuState.heightMapData) {
        const sampleRestored = Array.from(gpuState.heightMapData.slice(0, 9));
        logger.info(
          { sampleRestored, savedGameTime },
          "[storage:load:gpu] Restoring GPU simulation height map (first 9 values)",
        );
      }

      // Get all variables before destruction
      const allVars = waterSimulation.getAllVariables();

      // Destroy existing GPU simulation
      destroyGpuSimulation(allVars);

      // Create textures from saved state (includes surface material texture)
      const textures = createTexturesFromState(gpuState);
      logger.info(
        {
          heightMapSize: textures.heightMapTexture.image.data
            ? (textures.heightMapTexture.image.data as Float32Array).length
            : 0,
          waterHeightSize: textures.waterHeightTexture.image.data
            ? (textures.waterHeightTexture.image.data as Float32Array).length
            : 0,
          surfaceMaterialSize: textures.surfaceMaterialTexture.image.data
            ? (textures.surfaceMaterialTexture.image.data as Float32Array)
                .length
            : 0,
        },
        "[storage:load:gpu] Created textures from saved state (including terrain painting)",
      );

      // Recreate simulation with restored textures (surface material is handled in createSimulationResource)
      const renderer = getRenderer(world);
      if (renderer) {
        recreateSimulationWithSavedState(
          world,
          renderer,
          {
            heightMapTexture: textures.heightMapTexture,
            waterHeightTexture: textures.waterHeightTexture,
            velocityTexture: textures.velocityTexture,
            sedimentTexture: textures.sedimentTexture,
            cloudsTexture: textures.cloudsTexture,
            waterQualityTexture: textures.waterQualityTexture,
            terrainQualityTexture: textures.terrainQualityTexture,
            surfaceMaterialTexture: textures.surfaceMaterialTexture, // Include surface material texture
          },
        );
        logger.info(
          "[storage:load:gpu] Successfully recreated simulation with restored state including terrain painting",
        );
      } else {
        logger.error(
          "[storage:load:gpu:error] Renderer not available for simulation recreation",
        );
      }

      // Restore gameTime to the saved value so simulation continues from correct point
      if (typeof savedGameTime === "number") {
        world.gameTime = savedGameTime;
        logger.info(
          { restoredGameTime: savedGameTime },
          "[storage:load:gpu] Restored gameTime for proper resume",
        );
      }

      logger.info(
        "[storage:load:gpu] GPU simulation state restoration complete (includes terrain painting)",
      );
    } catch (error) {
      logger.error(
        { error, gpuSimulationStateLength: gpuSimulationState.length },
        "[storage:load:gpu:error] Failed to restore GPU simulation checkpoint",
      );
    }
  } else {
    logger.warn(
      {
        hasWaterSimulation: !!waterSimulation,
        hasGPUState: !!gpuSimulationState,
      },
      "[storage:load:gpu] Skipping GPU restoration - missing simulation or checkpoint",
    );
  }
  updateGPUSimulationUniforms(world);

  // Update visualization uniforms to point to the restored simulation textures
  // This ensures water flow is visible immediately after loading, even when paused
  updateVisualizationUniformsAfterLoad(world);

  logger.info(
    { storageKey },
    "[storage:load:end] Load from in-memory storage complete (simulation paused to preserve restored state)",
  );

  // Pause the simulation to prevent it from overwriting restored state
  world.isPaused = true;
};

/**
 * Update GPU simulation uniforms with the current gameTime.
 * This ensures that after loading, the GPU simulation shows the correct frame
 * even if the simulation is paused.
 *
 * Unlike compute(), this function only updates uniforms without running GPU computation,
 * so it doesn't advance the simulation state.
 */
const updateGPUSimulationUniforms = (world: GameWorldContext): void => {
  const waterSimulation = getWaterSimulation(world);
  if (!waterSimulation) {
    logger.warn(
      "[storage:updateGPUSimulationUniforms] waterSimulation not initialized",
    );
    return;
  }

  waterSimulation.compute(0, world.gameTime);
};

/**
 * Update visualization material uniforms to point to the restored simulation textures.
 * This is called after loading a saved game to ensure the water flow is visible
 * immediately, even when the simulation is paused.
 */
const updateVisualizationUniformsAfterLoad = (
  world: GameWorldContext,
): void => {
  const waterSimulation = getWaterSimulation(world);
  if (!waterSimulation) {
    logger.warn(
      "[storage:updateVisualizationUniformsAfterLoad] waterSimulation not initialized",
    );
    return;
  }

  const { showVelocity } = world;
  const material = getMaterial(MaterialEnum.WaterFlow) as THREE.ShaderMaterial;

  // Check if this is a testing simulation material
  const isTestingMaterial = world.visualizationMode === 6;

  if (isTestingMaterial) {
    logger.debug(
      "[storage:updateVisualizationUniformsAfterLoad] Using TestingSimulation material",
    );
    const testingMaterial = getMaterial(
      MaterialEnum.TestingSimulation,
    ) as THREE.ShaderMaterial;
    const uniform =
      getUniforms<
        import("@/scene/resources/material").TestingVisualizationUniforms
      >(testingMaterial);
    const testingTexture = waterSimulation.getTestingTexture();
    uniform.uTestingTexture.value = testingTexture;
  } else if (world.visualizationMode === 8) {
    // Reflections owns its material, so point it at the rebuilt simulation
    // textures the same way the water flow view does after a load.
    const reflectionsMaterial = getMaterial(
      MaterialEnum.Reflections,
    ) as THREE.ShaderMaterial;
    const uniforms =
      getUniforms<
        import("@/scene/resources/material").ReflectionVisualizationUniforms
      >(reflectionsMaterial);
    uniforms.uWaterHeightmap.value = waterSimulation.getSimulationTexture();
    uniforms.uCloudShadowMap.value = waterSimulation.getCloudShadowTexture();
    uniforms.uLightPosition.value.x = world.sunPosition.x;
    uniforms.uLightPosition.value.y = world.sunPosition.y;
    uniforms.uLightPosition.value.z = world.sunPosition.z;

    const surfaceMaterialTexture = getTexture(TextureEnum.SurfaceMaterialMap);
    if (surfaceMaterialTexture) {
      uniforms.uSurfaceMaterialMap.value = surfaceMaterialTexture;
    }
  } else {
    // Update water visualization uniforms
    const usesWaterVisualization =
      world.visualizationMode === 4 || // Water Flow
      world.visualizationMode === 5 || // Water Flow (show velocity)
      world.visualizationMode === 7; // Water Quality: same material, so the same post-load refresh

    if (usesWaterVisualization) {
      const uniforms =
        getUniforms<
          import("@/scene/resources/material").WaterVisualizationUniforms
        >(material);
      uniforms.uShowVelocity.value = showVelocity ? 1 : 0;
      uniforms.uLightPosition.value.x = world.sunPosition.x;
      uniforms.uLightPosition.value.y = world.sunPosition.y;
      uniforms.uLightPosition.value.z = world.sunPosition.z;

      // Get dynamic height map (always needed for other materials)
      const dynamicHeightMap = waterSimulation.getDynamicHeightMapTexture();

      // Update mesh geometry from GPU height map (wireframe follows contours)
      const heightMapVariable = waterSimulation.getHeightMapVariable();
      const gpuCompute = waterSimulation.getGpuCompute();
      if (gpuCompute) {
        const heightRenderTarget =
          gpuCompute.getCurrentRenderTarget(heightMapVariable);
        updateTerrainGeometryFromRenderTarget(
          heightRenderTarget,
          getRenderer(world)!,
          waterSimulation.getTerrainHeightEditor(),
        );
      }

      // Update all simulation textures that were not available at material init time
      setTexture(TextureEnum.HeightMap, dynamicHeightMap);

      uniforms.uHeightMap.value = dynamicHeightMap;
      uniforms.uWaterHeightmap.value = waterSimulation.getSimulationTexture();
      uniforms.uCloudShadowMap.value = waterSimulation.getCloudShadowTexture();
      uniforms.uVelocityMap.value = waterSimulation.getVelocityTexture();

      // The substance maps belong to Variables that load destroyed and rebuilt, so the material still holds the old,
      // disposed textures until these lines run. Without them the Water Quality view shows nothing while paused -
      // which is precisely when a player looks at it after loading.
      uniforms.uPollutantMap.value = waterSimulation.getPollutantTexture();
      uniforms.uTerrainSubstanceMap.value =
        waterSimulation.getTerrainQualityTexture();

      // Update surface material map (shared texture used for both visualization and simulation)
      const surfaceMaterialTexture = getTexture(TextureEnum.SurfaceMaterialMap);
      if (surfaceMaterialTexture) {
        uniforms.uSurfaceMaterialMap.value = surfaceMaterialTexture;
      }
    }

    // Also update other materials that use the height map for displacement
    const heightVizMaterial = getMaterial(
      MaterialEnum.HeightVisualization,
    ) as THREE.ShaderMaterial;
    if (heightVizMaterial.uniforms.uHeightMap) {
      heightVizMaterial.uniforms.uHeightMap.value =
        waterSimulation.getDynamicHeightMapTexture();
    }

    const slopeMaterial = getMaterial(
      MaterialEnum.Slope,
    ) as THREE.ShaderMaterial;
    if (slopeMaterial.uniforms.uHeightMap) {
      slopeMaterial.uniforms.uHeightMap.value =
        waterSimulation.getDynamicHeightMapTexture();
    }
  }
};

/**
 * Clear ECS state and custom context from in-memory storage
 */
export const clearWorldStorage = (storageKey = "ecs-snapshot"): void => {
  logger.info(
    { storageKey },
    "[storage:clear:start] Clearing in-memory storage",
  );
  inMemoryStorage.delete(storageKey);
  logger.info({ storageKey }, "[storage:clear:end] Storage cleared");
};
