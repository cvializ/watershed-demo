import type { ShaderMaterial } from "three";

import type { RendererSystem } from "@/renderer/types";

import { cropGustTracker } from "@/renderer/resources/cropGusts";
import { getGameClock } from "@/renderer/resources/loop";
import { trackWind } from "@/renderer/resources/wind";
import { getWaterSimulation } from "@/resources";
import {
  getMaterial,
  MaterialEnum,
  type ReflectionVisualizationUniforms,
  type TestingVisualizationUniforms,
  type WaterVisualizationUniforms,
} from "@/scene/resources/material";
import { getTexture, setTexture, TextureEnum } from "@/scene/resources/texture";
import { logger } from "@/utils/logger";
import { getUniforms } from "@/utils/uniformUtils";

/**
 * Push the frame's world state into the visualization materials' uniforms.
 *
 * Runs after the terrain geometry pass: the water and reflections materials
 * bind the dynamic height map and simulation textures the compute pass just
 * committed, and the height/slope materials bind the same height map. It also
 * sets the cloud compute shader's weather for the next pass, so the sky keeps
 * easing toward the wind the weather pane set.
 *
 * The tracked wind is sampled once here: it drives both the crop gust trail
 * bound on the water flow view and the wind the sky is drawn with, so the crop
 * waves along the bearing the clouds travel instead of at an angle to it.
 */
export const uniformSyncSystem: RendererSystem = (
  world,
  _scene,
  _renderer,
  _dt,
) => {
  // Skip updates when game is paused
  if (world.isPaused) {
    return;
  }

  const waterSimulation = getWaterSimulation(world);
  if (!waterSimulation) {
    return;
  }

  const clock = getGameClock(world);
  const gameTime = clock ? clock.getTime() : 0;

  const { showVelocity } = world;

  // Where the gusts over the crop stand: the wind the weather pane is riding,
  // drawn by the forecast rather than read off the sliders, so a wind changes
  // over the interval the pane sets instead of the moment the slider moves -
  // kept on the same three tracked values the clouds are kept on, so the crop
  // blows along the bearing that wind actually drives the sky down instead of
  // at an angle to it, and a change of wind carries a gust on from wherever the
  // old wind left it. Sampled once per pass so the water flow view and the
  // reflections view of a field wave in step.
  const wind = trackWind(world, gameTime);

  // The crop's gusts ride the wind the forecast drew - given to the tracker as
  // the wind aimed at (a drift in the cloud texture's frame, like the pane
  // sets it), which the tracker turns into the field's frame itself: the crop
  // is drawn in world xz, so the same wind has to be measured along the
  // bearing it actually drives the sky down - and the distance banked against
  // it keeps the march going from wherever the wind before it left it.
  const cropGusts = cropGustTracker.trail(
    { cloudWindX: wind.wind.x, cloudWindY: wind.wind.y },
    gameTime,
  );

  // Only update water/simulation uniforms for modes that use them
  const showsPollutants = world.visualizationMode === 7; // Water Quality: same material, substance overlay on top

  const usesWaterVisualization =
    world.visualizationMode === 4 || // Water Flow
    world.visualizationMode === 5 || // Water Flow (show velocity)
    showsPollutants; // Water Quality

  const material = getMaterial(MaterialEnum.WaterFlow) as ShaderMaterial;

  // Check if this is a testing simulation material
  const isTestingMaterial = world.visualizationMode === 6;

  // Reflections shows the same bodies of water with a mirror-like surface,
  // but on its own material so the water flow view stays untouched.
  const isReflectionsMaterial = world.visualizationMode === 8;

  if (isTestingMaterial) {
    logger.debug("[simulation:testing] Using TestingSimulation material");
    const testingMaterial = getMaterial(
      MaterialEnum.TestingSimulation,
    ) as ShaderMaterial;
    const uniform = getUniforms<TestingVisualizationUniforms>(testingMaterial);
    const testingTexture = waterSimulation.getTestingTexture();
    uniform.uTestingTexture.value = testingTexture;
  } else if (usesWaterVisualization) {
    // Update water visualization uniforms
    const uniforms = getUniforms<WaterVisualizationUniforms>(material);
    uniforms.uShowVelocity.value = showVelocity ? 1 : 0;
    // Written every pass this branch runs, so leaving Water Quality mode clears the overlay rather than leaving
    // a stale tint on the water flow view.
    uniforms.uShowPollutants.value = showsPollutants ? 1 : 0;
    uniforms.uPollutantSpecies.value = world.pollutantSpecies;
    // Advance the wind over the crop with the same logical clock the simulation runs on, so the
    // grain waves at the pace the game runs at rather than the wall clock's.
    uniforms.uTime.value = gameTime;
    // The gusts ride the wind the forecast drew for this interval - turned
    // into the field's frame and measured from the distance its previous winds
    // covered - so that wind is both the direction the gust train marches
    // along and the strength
    // it marches at, the march carries on across a wind change rather than
    // restarting from the clock, and a wind of nothing leaves the stand upright
    // and still.
    uniforms.uWind.value.set(cropGusts.wind.x, cropGusts.wind.y);
    uniforms.uGustDrift.value.set(
      cropGusts.bankedDrift.x,
      cropGusts.bankedDrift.y,
    );
    uniforms.uGustSetTime.value = cropGusts.windSetTime;
    uniforms.uLightPosition.value.x = world.sunPosition.x;
    uniforms.uLightPosition.value.y = world.sunPosition.y;
    uniforms.uLightPosition.value.z = world.sunPosition.z;
  }

  // Get dynamic height map (always needed for other materials)
  const dynamicHeightMap = waterSimulation.getDynamicHeightMapTexture();

  // Update water visualization with dynamic height map (modified by sediment) and all simulation textures
  if (usesWaterVisualization) {
    setTexture(TextureEnum.HeightMap, dynamicHeightMap);

    const waterUniforms = getUniforms<WaterVisualizationUniforms>(material);
    waterUniforms.uHeightMap.value = dynamicHeightMap;
    // Update all simulation textures that were not available at material init time
    waterUniforms.uWaterHeightmap.value =
      waterSimulation.getSimulationTexture();
    waterUniforms.uCloudShadowMap.value =
      waterSimulation.getCloudShadowTexture();
    waterUniforms.uVelocityMap.value = waterSimulation.getVelocityTexture();
    waterUniforms.uPollutantMap.value = waterSimulation.getPollutantTexture();
    // The ground's share of the same substances, bound in the same pass so the shader can sample both behind one
    // flag rather than guarding two lifetimes separately.
    waterUniforms.uTerrainSubstanceMap.value =
      waterSimulation.getTerrainQualityTexture();

    // Update surface material map (shared texture used for both visualization and simulation)
    const surfaceMaterialTexture = getTexture(TextureEnum.SurfaceMaterialMap);
    if (surfaceMaterialTexture) {
      waterUniforms.uSurfaceMaterialMap.value = surfaceMaterialTexture;
    }
  }

  // Bind the same simulation textures on the Reflections material while that
  // view is active; the material is only ever displayed in mode 8.
  if (isReflectionsMaterial) {
    const reflectionsMaterial = getMaterial(
      MaterialEnum.Reflections,
    ) as ShaderMaterial;
    const uniforms =
      getUniforms<ReflectionVisualizationUniforms>(reflectionsMaterial);
    uniforms.uWaterHeightmap.value = waterSimulation.getSimulationTexture();
    uniforms.uCloudShadowMap.value = waterSimulation.getCloudShadowTexture();
    uniforms.uTime.value = gameTime;
    // Same tracked wind as the water flow view, so a crop field looks the same from
    // the water it grew on as it does from above it.
    uniforms.uWind.value.set(cropGusts.wind.x, cropGusts.wind.y);
    uniforms.uGustDrift.value.set(
      cropGusts.bankedDrift.x,
      cropGusts.bankedDrift.y,
    );
    uniforms.uGustSetTime.value = cropGusts.windSetTime;
    uniforms.uLightPosition.value.x = world.sunPosition.x;
    uniforms.uLightPosition.value.y = world.sunPosition.y;
    uniforms.uLightPosition.value.z = world.sunPosition.z;
    const surfaceMaterialTexture = getTexture(TextureEnum.SurfaceMaterialMap);
    if (surfaceMaterialTexture) {
      uniforms.uSurfaceMaterialMap.value = surfaceMaterialTexture;
    }
  }

  // Also update other materials that use the height map for displacement
  const heightVizMaterial = getMaterial(
    MaterialEnum.HeightVisualization,
  ) as ShaderMaterial;
  if (heightVizMaterial.uniforms.uHeightMap) {
    heightVizMaterial.uniforms.uHeightMap.value = dynamicHeightMap;
  }

  const slopeMaterial = getMaterial(MaterialEnum.Slope) as ShaderMaterial;
  if (slopeMaterial.uniforms.uHeightMap) {
    slopeMaterial.uniforms.uHeightMap.value = dynamicHeightMap;
  }

  // Push weather parameters into the cloud compute shader: the wind the
  // forecast has reached, not the wind the sliders point at, so the sky eases
  // round to wherever the pane last aimed it over the interval the pane set.
  waterSimulation.getClouds().setWeather(
    {
      cloudWindX: wind.wind.x,
      cloudWindY: wind.wind.y,
      cloudSpeed: world.cloudSpeed,
      cloudScale: world.cloudScale,
      cloudDensity: world.cloudDensity,
    },
    gameTime,
  );
};
