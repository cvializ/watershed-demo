import * as THREE from "three";

import type { WaterFlowVisualization } from "@/gpu/waterFlowSimulation/createGpuWaterFlowSimulation";

import {
  MATERIAL_TYPE_IDS,
  type SurfaceMaterialTexture,
} from "@/scene/resources/textures/surfaceMaterial";
import { logger } from "@/utils/logger";

/**
 * Standing water turns grass into marsh, and a marsh that stays dry turns back into grass -
 * both on the timescale of an in-game day.
 *
 * The water lives on the GPU (the waterHeight variable) but the surface material it should change
 * lives on the CPU (the surface material texture), so this module runs the evolution on the CPU
 * side: it samples the GPU water field at a throttled rate, banks a "wetness memory" per texel in
 * the surface material texture's G channel (in-game days of standing water, 0..1), and a
 * "dryness memory" in its B channel (in-game days a marsh has stood dry in a row, 0..1), then
 * flips a grassed texel to marsh once the wetness memory passes the conversion threshold and a
 * marshed texel back to grass once the dryness memory has run a full day.
 *
 * Why a throttled readback and not a new compute variable: the phenomenon unfolds over a whole
 * in-game day (about 12.6 s at the default sun speed), so a sample every few tenths of a second is
 * far finer than the timescale it serves, and the conversion decision has to run on the CPU
 * anyway because it writes the CPU-owned material ids. The memories' homes are the surface
 * material texture's G and B channels, and every save path (manager save/load, the simulation
 * save, export/import) already carries all four channels, so a half-banked day survives all of
 * them with no new persistence plumbing.
 *
 * The bookkeeping, per texel:
 * - A film at least WET_DEPTH deep (the same threshold the quality and visualization shaders
 *   use, so "there is water here" means one thing) banks memory linearly toward a full day,
 *   capped at one: a cell that has stood wet continuously for a day holds a full day's memory.
 * - A dry cell forgets the wetness memory exponentially (DRY_DECAY_PER_DAY), so a flooded season
 *   fades over a couple of dry days rather than haunting the cell forever, and a short dry spell
 *   leaves most of the memory behind - the landscape remembers a wet spring, it does not keep a
 *   calendar.
 * - Memory is stored quantized to MEMORY_STEPS_PER_DAY of a day, so the texture only re-uploads
 *   when a stored value actually moved, not on every integration pass.
 * - A grassed texel whose wetness memory reaches CONVERSION_THRESHOLD becomes marsh. A marshed
 *   texel banks its dry days in the surface material texture's B channel (the dryness memory,
 *   0..1); any film of standing water breaks the streak and restarts it, and a full dry day
 *   (REVERSION_THRESHOLD) turns the marsh back into grass - a fen where the water has left for
 *   good is no longer a fen. Conversion in either direction resets the dryness memory, and so
 *   does painting, so a re-established ground gets a fresh day in both directions.
 *
 * Only grass turns into marsh, as asked: water banks memory on every ground (it is a property
 * of the landscape, not of the label), but nothing else in the material table turns into
 * wetland. The dryness memory is the other way round - it is the marsh's own bookkeeping, and
 * only marshed texels bank it.
 */

/**
 * A film at least this deep counts as standing water - the same threshold
 * water-visualization.frag and the quality shaders apply, so wet means one thing
 * across the simulation rather than two. It is stored as the float32 rounding of 0.01 -
 * the precision of the water height field read back here and of the GLSL literal the
 * shaders compare against. A plain JS double 0.01 sits above that rounding, and comparing
 * float32 readback values against it would call the boundary cell dry when the shaders
 * call it wet.
 */
const WET_DEPTH = new Float32Array([0.01])[0];

/**
 * How finely the stored memory is quantized, in steps of a day. A day's worth of fill then
 * moves the stored value at most MEMORY_STEPS_PER_DAY times, which is what keeps the texture
 * upload off the frame that is merely integrating an unchanged value.
 */
const MEMORY_STEPS_PER_DAY = 32;

/**
 * How fast a dry cell forgets, first order in days: a factor of e^-1.4 per dry day, so one
 * dry day leaves a quarter of a banked day and two leave a sixth of a quarter. Slow enough
 * that a wet spring is remembered into the summer, fast enough that the memory goes quiet
 * (snaps to zero below MEMORY_EPSILON) within a couple of dry days.
 */
const DRY_DECAY_PER_DAY = 1.4;

/**
 * Banked-memory fraction at which a grassed cell converts to marsh: ninety percent of a full
 * day, so the flip lands on the in-game-day timescale the player asked for, just inside the
 * quantum grid rather than on the 1.0 boundary.
 */
const CONVERSION_THRESHOLD = 0.9;

/**
 * Banked dryness at which a marshed cell turns back into grass: a full in-game day of standing
 * dry, the exact mirror of the wet rule's timescale. Unlike CONVERSION_THRESHOLD it sits on the
 * 1.0 boundary, because the dryness memory is banked only while the cell actually stays dry and
 * resets on the first film of water, so it has no "fifty percent of a day of standing water"
 * edge case to sit clear of.
 */
const REVERSION_THRESHOLD = 1.0;

/** Below this a decayed memory is noise, so it snaps to exactly zero and the cell goes quiet. */
const MEMORY_EPSILON = 1e-4;

/**
 * How often the CPU samples the GPU water field. A day is 2π / sunSpeed seconds (12.57 s at
 * the default sun speed of 0.5), so a sample this often resolves the memory to well under
 * a percent of a day.
 */
const SAMPLE_INTERVAL_SECONDS = 0.25;

const TWO_PI = Math.PI * 2;

/**
 * What one integration pass did to the surface material array.
 */
export type WetMemoryIntegrationResult = {
  /**
   * True when any texel's stored memory or material id changed, so the caller knows whether
   * the texture needs re-uploading.
   */
  changed: boolean;
  /**
   * How many grassed texels turned into marsh during this pass.
   */
  convertedCount: number;
  /**
   * How many marshed texels stood dry for a full day and turned back into grass during this
   * pass.
   */
  revertedCount: number;
};

/**
 * Integrate one sample of the water field into the surface material array, mutating it in place.
 *
 * Pure over its two arrays, so it runs at double precision in a unit test without a renderer:
 * the GPU only ever decides how deep the water is, everything this function does is memory
 * bookkeeping plus the conversion rule.
 *
 * @param waterDepthData - RGBA readback of the water height variable (R = depth in world units)
 * @param surfaceData - The surface material texture's backing array, mutated in place (R = material id, G = wetness memory, B = dryness memory)
 * @param elapsedSeconds - Game time since the previous sample
 * @param dayLengthSeconds - One in-game day in seconds (2π / sunSpeed)
 */
export const integrateWetMemory = (
  waterDepthData: Float32Array,
  surfaceData: Float32Array,
  elapsedSeconds: number,
  dayLengthSeconds: number,
): WetMemoryIntegrationResult => {
  // A day that never ends (sun at rest) means neither filling nor forgetting.
  const dayFraction =
    dayLengthSeconds > 0 ? elapsedSeconds / dayLengthSeconds : 0.0;
  const dryDecay = Math.exp(-DRY_DECAY_PER_DAY * dayFraction);
  const texelCount = Math.min(surfaceData.length, waterDepthData.length) / 4;

  let changed = false;
  let convertedCount = 0;
  let revertedCount = 0;

  for (let texel = 0; texel < texelCount; texel++) {
    const index = texel * 4;
    const depth = waterDepthData[index];
    const materialId = surfaceData[index];
    const memory = surfaceData[index + 1];
    const dryMemory = surfaceData[index + 2];

    let nextMemory: number;
    if (depth >= WET_DEPTH) {
      nextMemory = Math.min(1.0, memory + dayFraction);
    } else if (memory > 0) {
      nextMemory = memory * dryDecay;
      if (nextMemory < MEMORY_EPSILON) {
        nextMemory = 0.0;
      }
    } else {
      nextMemory = 0.0;
    }

    const quantizedMemory =
      Math.round(nextMemory * MEMORY_STEPS_PER_DAY) / MEMORY_STEPS_PER_DAY;
    if (quantizedMemory !== memory) {
      surfaceData[index + 1] = quantizedMemory;
      changed = true;
    }

    // The dryness memory is the marsh's bookkeeping, the mirror of the wetness one: a marshed
    // cell banks dry days linearly while it stands dry, and a film of standing water breaks the
    // streak and restarts it from nothing.
    let quantizedDry = 0.0;
    if (
      materialId > MATERIAL_TYPE_IDS.marsh - 0.5 &&
      materialId < MATERIAL_TYPE_IDS.marsh + 0.5
    ) {
      const nextDry =
        depth >= WET_DEPTH
          ? 0.0
          : Math.min(1.0, dryMemory + dayFraction);
      quantizedDry =
        Math.round(nextDry * MEMORY_STEPS_PER_DAY) / MEMORY_STEPS_PER_DAY;
      if (quantizedDry !== dryMemory) {
        surfaceData[index + 2] = quantizedDry;
        changed = true;
      }
    }

    // Grass is the only material the wetness memory turns, and only once it banks the
    // threshold - a cell that has stood wet for the day the player expects a marsh from. The
    // half-open band is the same nearest-id tolerance the shader tables resolve their ids with.
    if (
      quantizedMemory >= CONVERSION_THRESHOLD &&
      materialId > MATERIAL_TYPE_IDS.grass - 0.5 &&
      materialId < MATERIAL_TYPE_IDS.grass + 0.5
    ) {
      surfaceData[index] = MATERIAL_TYPE_IDS.marsh;
      // A new marsh starts its dry history from nothing.
      surfaceData[index + 2] = 0.0;
      convertedCount += 1;
      changed = true;
    } else if (
      quantizedDry >= REVERSION_THRESHOLD &&
      materialId > MATERIAL_TYPE_IDS.marsh - 0.5 &&
      materialId < MATERIAL_TYPE_IDS.marsh + 0.5
    ) {
      // A marsh that has stood dry for the whole day the wet rule promised it: back to a sward.
      // The wetness memory is the landscape's, not the label's, so it stays banked on the cell
      // - this sward already knows a flood happened here.
      surfaceData[index] = MATERIAL_TYPE_IDS.grass;
      surfaceData[index + 2] = 0.0;
      revertedCount += 1;
      changed = true;
    }
  }

  return { changed, convertedCount, revertedCount };
};

/**
 * The landscape's memory of standing water, stepped from the running simulation.
 */
export type SurfaceEvolution = {
  /**
   * Samples the GPU water field (throttled to SAMPLE_INTERVAL_SECONDS) and folds it into the
   * surface material texture's wetness memory, converting grass to marsh where a day has
   * banked and marsh back to grass where a day has run dry. Call once per frame with the game
   * clock's logical time: sampling throttles against that clock, so a paused game banks
   * nothing.
   *
   * @param gameTime - Logical game time in seconds (the clock the sun and the memory both ride)
   * @param sunSpeed - Sun angular speed in radians per second; the day it orbits in is the memory's unit
   */
  step: (gameTime: number, sunSpeed: number) => void;
};

/**
 * Creates the surface evolution runner: the throttled readback of the water field, the
 * integration over the surface material texture's memory channel, and the re-upload of a
 * texture whose stored values actually moved.
 *
 * @param surfaceMaterialTexture - The manager owning the terrain painting texture the memory lives in
 * @param waterSimulation - The running water flow simulation to sample the water height from
 * @param renderer - The renderer that reads the water height render target back
 * @param gridWidth - Width in texels of the square simulation grid
 */
export const createSurfaceEvolution = (
  surfaceMaterialTexture: SurfaceMaterialTexture,
  waterSimulation: WaterFlowVisualization,
  renderer: THREE.WebGLRenderer,
  gridWidth: number,
): SurfaceEvolution => {
  const readback = new Float32Array(gridWidth * gridWidth * 4);
  let lastSampleTime: number | null = null;

  const step = (gameTime: number, sunSpeed: number): void => {
    if (lastSampleTime === null) {
      lastSampleTime = gameTime;
      return;
    }

    const elapsedSeconds = gameTime - lastSampleTime;
    if (elapsedSeconds < SAMPLE_INTERVAL_SECONDS) {
      return;
    }
    lastSampleTime = gameTime;

    const waterHeightRenderTarget = waterSimulation
      .getGpuCompute()
      .getCurrentRenderTarget(waterSimulation.getWaterHeightVariable());
    renderer.readRenderTargetPixels(
      waterHeightRenderTarget,
      0,
      0,
      gridWidth,
      gridWidth,
      readback,
    );

    // One in-game day in real seconds: the sun's orbit, the same day the sky shows the player.
    // A sun at rest means a day that never ends, and a day that never ends banks nothing.
    const dayLengthSeconds = sunSpeed > 0 ? TWO_PI / sunSpeed : Infinity;

    const result = integrateWetMemory(
      readback,
      surfaceMaterialTexture.getRawData(),
      elapsedSeconds,
      dayLengthSeconds,
    );

    if (result.changed) {
      surfaceMaterialTexture.markNeedsUpdate();
    }
    if (result.convertedCount > 0) {
      logger.info(
        { convertedCount: result.convertedCount },
        "[surface-evolution] grass turned to marsh",
      );
    }
    if (result.revertedCount > 0) {
      logger.info(
        { revertedCount: result.revertedCount },
        "[surface-evolution] marsh dried to grass",
      );
    }
  };

  return { step };
};
