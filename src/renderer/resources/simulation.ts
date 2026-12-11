import * as THREE from "three";

import type { GameWorldContext } from "@/context";

import { createCloudSphereSystem } from "@/gpu/waterFlowSimulation/createCloudSphereSystem";
import {
  createGpuWaterFlowSimulation,
  type SavedSimulationTextures,
} from "@/gpu/waterFlowSimulation/createGpuWaterFlowSimulation";
import { MeshEnum, setMesh } from "@/scene/resources/mesh";
import { setOrganicMatterDepositor } from "@/scene/resources/organicMatterDeposition";
import { setSurfaceMaterialTexture } from "@/scene/resources/surfaceMaterialTexture";
import { setTexture, TextureEnum } from "@/scene/resources/texture";
import { createDisplacementTextureResource } from "@/scene/resources/textures/displacement";
import {
  createSurfaceMaterialTexture,
  type SurfaceMaterialTexture,
} from "@/scene/resources/textures/surfaceMaterial";
import { TERRAIN_SIZE } from "@/terrain/constants";
import {
  createSurfaceEvolution,
  type SurfaceEvolution,
} from "@/terrain/surfaceEvolution";
import { logger } from "@/utils/logger";

const SIM_SIZE = 512;

export const createSimulationResource = (
  world: GameWorldContext,
  renderer: THREE.WebGLRenderer,
  savedTextures?: SavedSimulationTextures,
): {
  waterSimulation: ReturnType<typeof createGpuWaterFlowSimulation>;
  cloudSphereSystem: ReturnType<typeof createCloudSphereSystem>;
  surfaceMaterialTexture: SurfaceMaterialTexture;
  surfaceEvolution: SurfaceEvolution;
} => {
  logger.info("[simulation:create]");

  // Create surface material texture for terrain painting
  const surfaceMaterialTexture = createSurfaceMaterialTexture(
    SIM_SIZE,
    TERRAIN_SIZE,
  );

  // If we have saved surface material data, restore it
  if (savedTextures && savedTextures.surfaceMaterialTexture) {
    const savedData = savedTextures.surfaceMaterialTexture.image
      .data as Float32Array;
    const currentTexture = surfaceMaterialTexture.getTexture();

    // Copy the saved data into the current texture
    const currentTextureAsDataTexture = currentTexture as THREE.DataTexture;
    const currentData =
      currentTextureAsDataTexture.image &&
      "data" in currentTextureAsDataTexture.image
        ? (currentTextureAsDataTexture.image.data as Float32Array | undefined)
        : undefined;
    if (currentData && currentData instanceof Float32Array) {
      // Copy data from saved texture to current texture
      for (let i = 0; i < Math.min(savedData.length, currentData.length); i++) {
        currentData[i] = savedData[i];
      }
      currentTexture.needsUpdate = true;
    }

    logger.info(
      { savedDataLength: savedData.length },
      "[simulation:create] Restored surface material texture from saved state",
    );
  }

  const surfaceMaterialMap = surfaceMaterialTexture.getTexture();
  setTexture(TextureEnum.SurfaceMaterialMap, surfaceMaterialMap);
  // Publish the manager too: terrain readers and grazers need the material
  // lookups, not just the GPU texture.
  setSurfaceMaterialTexture(world, surfaceMaterialTexture);

  const waterSimulation = createGpuWaterFlowSimulation(
    SIM_SIZE,
    TERRAIN_SIZE,
    renderer,
    createDisplacementTextureResource(SIM_SIZE, TERRAIN_SIZE),
    surfaceMaterialMap,
    savedTextures, // Pass saved textures for recreation
  );

  const cloudShadowTexture = waterSimulation.getCloudShadowTexture();
  setTexture(TextureEnum.CloudShadowMap, cloudShadowTexture);

  const velocityTexture = waterSimulation.getVelocityTexture();
  setTexture(TextureEnum.VelocityMap, velocityTexture);

  const simulationTexture = waterSimulation.getSimulationTexture();
  setTexture(TextureEnum.WaterHeightMap, simulationTexture);

  // Get sediment flow texture from GPU simulation
  const sedimentFlowTexture = waterSimulation.getSedimentFlowTexture();
  setTexture(TextureEnum.SedimentFlowMap, sedimentFlowTexture);

  // Get testing texture from GPU simulation
  const testingTexture = waterSimulation.getTestingTexture();
  setTexture(TextureEnum.TestingTexture, testingTexture);

  // Get dynamic height map texture (modified by sediment erosion/deposition)
  const dynamicHeightMapTexture = waterSimulation.getDynamicHeightMapTexture();
  setTexture(TextureEnum.HeightMap, dynamicHeightMapTexture);

  // Create cloud sphere system using the cloud texture from GPU simulation
  const cloudTexture = waterSimulation.getCloudShadowTexture();
  const cloudSphereSystem = createCloudSphereSystem(renderer, cloudTexture);

  // Store cloud mesh in cache for type-safe access
  const cloudMesh = cloudSphereSystem.getMesh();
  if (cloudMesh) {
    setMesh(MeshEnum.CloudMesh, cloudMesh);
  }

  // Publish the ground's depositor alongside the terrain texture it shares the graph with: grazers declare organic
  // matter through this holder rather than reaching into the compute graph, and a load that recreates the simulation
  // republishes it bound to the new graph.
  setOrganicMatterDepositor(world, waterSimulation.addOrganicDeposit);

  // The landscape's memory of standing water, bound to the same texture the painting system owns
  // (its G and B channels are the wetness and dryness memories' homes) and the same graph the
  // water it remembers is computed in.
  const surfaceEvolution = createSurfaceEvolution(
    surfaceMaterialTexture,
    waterSimulation,
    renderer,
    SIM_SIZE,
  );

  return {
    waterSimulation,
    cloudSphereSystem,
    surfaceMaterialTexture,
    surfaceEvolution,
  };
};
