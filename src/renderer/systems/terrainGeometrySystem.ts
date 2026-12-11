import type { RendererSystem } from "@/renderer/types";

import { getGameClock } from "@/renderer/resources/loop";
import { getSurfaceEvolution, getWaterSimulation } from "@/resources";
import { updateTerrainGeometryFromRenderTarget } from "@/scene/systems/updateTerrainGeometry";
import { logger } from "@/utils/logger";

/**
 * Run the GPU water simulation and rebuild the terrain mesh geometry from the
 * height field it commits.
 *
 * Runs before the uniform sync: the uniform sync binds the textures this pass
 * produces, and before the cloud system, whose sphere samples the cloud shadow
 * texture this pass also commits. The per-frame simulation parameters (erosion,
 * repose, relax) are forwarded here rather than written as GPU uniforms, so the
 * shader's parameter names stay private to the simulation (plan A16).
 */
export const terrainGeometrySystem: RendererSystem = (
  world,
  _scene,
  renderer,
  dt,
) => {
  // Skip updates when game is paused
  if (world.isPaused) {
    return;
  }

  const waterSimulation = getWaterSimulation(world);
  if (!waterSimulation) {
    logger.warn("[simulation:skip] waterSimulation not initialized");
    return;
  }

  const clock = getGameClock(world);
  const gameTime = clock ? clock.getTime() : 0;

  logger.debug(
    { gameTime },
    "[simulation:gameTime] Current game time from clock",
  );

  // Forward the erosion slider into the simulation's own API rather than writing a GPU uniform
  // directly, so the shader's parameter names stay private to the simulation (plan A16)
  waterSimulation.setSedimentErosionRate(world.erosionRate);

  // Forward repose angle and relax rate for terrain relaxation behavior
  waterSimulation.setTerrainReposeAngle(world.reposeAngle);
  waterSimulation.setTerrainRelaxRate(world.relaxRate);

  waterSimulation.compute(dt, gameTime);

  // Fold the frame's standing water into the landscape's memory of it: a grassed texel that has
  // stood wet for an in-game day turns into marsh, and a marsh that has stood dry for one turns
  // back to grass (src/terrain/surfaceEvolution.ts). Runs after
  // the compute pass so the sample reads the water this frame committed.
  const surfaceEvolution = getSurfaceEvolution(world);
  if (surfaceEvolution) {
    surfaceEvolution.step(gameTime, world.sunSpeed);
  }

  // Update mesh geometry from GPU height map (wireframe follows contours)
  // Access render target directly for reading
  const heightMapVariable = waterSimulation.getHeightMapVariable();
  const gpuCompute = waterSimulation.getGpuCompute();
  if (gpuCompute) {
    const heightRenderTarget =
      gpuCompute.getCurrentRenderTarget(heightMapVariable);
    // Re-apply the user-painted height field on top of the GPU heights every rebuild,
    // so keyboard (H/J) bumps survive the per-frame overwrite from the render target.
    updateTerrainGeometryFromRenderTarget(
      heightRenderTarget,
      renderer,
      waterSimulation.getTerrainHeightEditor(),
    );
  }
};
