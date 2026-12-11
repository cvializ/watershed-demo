import { expect, test } from "@playwright/test";
import {
  MATERIAL_TYPE_IDS,
  createSurfaceMaterialTexture,
} from "src/scene/resources/textures/surfaceMaterial";
import { TERRAIN_SIZE } from "src/terrain/constants";
import { integrateWetMemory } from "src/terrain/surfaceEvolution";

/**
 * The grass-to-marsh and marsh-to-grass rules of src/terrain/surfaceEvolution.ts, checked on the
 * pure integration core over plain arrays (no renderer, same reasoning as
 * tests/unit/sedimentConservation.test.ts): what the GPU decides is only how deep the
 * water is, everything else - banking, forgetting, the thresholds, the flips - is CPU
 * bookkeeping testable at double precision and microsecond cost.
 *
 * The invariants pinned here:
 * - A grassed cell that stands wet for a full in-game day becomes marsh, and only then:
 *   half a day remembered, then left dry, never converts, and the memory fades to zero.
 * - Memory survives a short dry spell (the landscape remembers, it does not keep a
 *   calendar), so interrupted wetness still banks toward the threshold.
 * - Water banks memory on every ground, but grass is the only material that turns.
 * - A marshed cell banks dry days in the texture's B channel; a film of standing water
 *   restarts the streak, and a full day of standing dry turns it back into grass. A
 *   freshly converted marsh starts its dry history from nothing, and a reverted sward
 *   keeps the landscape's (decayed) wetness memory but no dry history of its own.
 * - The stored memories sit quantized on steps of a day, and a cell whose stored values
 *   do not move neither banks nor forces a texture upload.
 * - Painting and clearing reset both memories (re-established ground starts its history),
 *   and the manager round trip converts through the same public surface a player sees.
 */

const GRID = 4;
const TEXELS = GRID * GRID;

/** One in-game day, in seconds. Any value works: the core speaks in fractions of a day. */
const DAY = 10;

/** An RGBA surface material array holding one material id everywhere, no memory yet. */
const surfaceFor = (materialId: number): Float32Array => {
  const data = new Float32Array(TEXELS * 4);
  for (let texel = 0; texel < TEXELS; texel++) {
    data[texel * 4] = materialId;
  }
  return data;
};

/** An RGBA water field of one uniform depth (the water height variable's R channel). */
const waterAt = (depth: number): Float32Array => {
  const data = new Float32Array(TEXELS * 4);
  for (let texel = 0; texel < TEXELS; texel++) {
    data[texel * 4] = depth;
  }
  return data;
};

const materialAt = (data: Float32Array, texel: number): number =>
  data[texel * 4];
const memoryAt = (data: Float32Array, texel: number): number =>
  data[texel * 4 + 1];
const dryMemoryAt = (data: Float32Array, texel: number): number =>
  data[texel * 4 + 2];

test("grass that stands under water for a full in-game day becomes marsh", () => {
  const surface = surfaceFor(MATERIAL_TYPE_IDS.grass);

  const result = integrateWetMemory(waterAt(0.05), surface, DAY, DAY);

  expect(result.convertedCount).toBe(TEXELS);
  expect(result.changed).toBe(true);
  for (let texel = 0; texel < TEXELS; texel++) {
    expect(materialAt(surface, texel)).toBe(MATERIAL_TYPE_IDS.marsh);
    expect(memoryAt(surface, texel)).toBe(1.0);
  }
});

test("half a day of standing water is remembered, then forgotten if the cell dries out", () => {
  const surface = surfaceFor(MATERIAL_TYPE_IDS.grass);

  integrateWetMemory(waterAt(0.05), surface, 0.5 * DAY, DAY);
  expect(materialAt(surface, 0)).toBe(MATERIAL_TYPE_IDS.grass);
  expect(memoryAt(surface, 0)).toBe(0.5);

  // A long dry spell: 0.5 * e^(-1.4 * 3) leaves under a hundredth of a step, so the
  // quantized memory snaps back to nothing and the cell goes quiet.
  const dried = integrateWetMemory(waterAt(0.0), surface, 3 * DAY, DAY);
  expect(memoryAt(surface, 0)).toBe(0.0);
  expect(materialAt(surface, 0)).toBe(MATERIAL_TYPE_IDS.grass);
  expect(dried.convertedCount).toBe(0);

  // And now the pass is a no-op: nothing to bank, nothing to forget, no upload.
  const idle = integrateWetMemory(waterAt(0.0), surface, DAY, DAY);
  expect(idle.changed).toBe(false);
  expect(idle.convertedCount).toBe(0);
});

test("a short dry spell slows the banking but does not erase it", () => {
  const surface = surfaceFor(MATERIAL_TYPE_IDS.grass);

  // 0.7 of a day banks to the nearest step: round(0.7 * 32) / 32 = 22 / 32.
  integrateWetMemory(waterAt(0.05), surface, 0.7 * DAY, DAY);
  expect(memoryAt(surface, 0)).toBe(22 / 32);

  // A tenth of a day dry decays it by e^-0.14: 0.6875 * 0.8694... rounds to 19 / 32.
  integrateWetMemory(waterAt(0.0), surface, 0.1 * DAY, DAY);
  expect(memoryAt(surface, 0)).toBe(19 / 32);

  // The next rain tops the remainder over the threshold and the sward becomes a fen.
  const result = integrateWetMemory(waterAt(0.05), surface, 0.4 * DAY, DAY);
  expect(result.convertedCount).toBe(TEXELS);
  expect(materialAt(surface, 0)).toBe(MATERIAL_TYPE_IDS.marsh);
  expect(memoryAt(surface, 0)).toBe(1.0);
});

test("water banks memory on every ground, but only grass turns to marsh", () => {
  const nonGrassIds: number[] = [
    MATERIAL_TYPE_IDS.bareDirt,
    MATERIAL_TYPE_IDS.rocks,
    MATERIAL_TYPE_IDS.cultivated,
    MATERIAL_TYPE_IDS.fallow,
    MATERIAL_TYPE_IDS.forest,
    MATERIAL_TYPE_IDS.marsh,
  ];

  for (const materialId of nonGrassIds) {
    const surface = surfaceFor(materialId);
    const result = integrateWetMemory(waterAt(0.05), surface, 2 * DAY, DAY);

    // Two full days of standing water bank the memory to full on any ground... A wet
    // marsh banks no dry days (standing water keeps breaking its streak)...
    for (let texel = 0; texel < TEXELS; texel++) {
      expect(memoryAt(surface, texel), `memory for id ${materialId}`).toBe(1.0);
      expect(
        dryMemoryAt(surface, texel),
        `dry memory for id ${materialId}`,
      ).toBe(0.0);
      // ...and nothing besides grass converts, and a marsh stays what it is.
      expect(materialAt(surface, texel), `material for id ${materialId}`).toBe(
        materialId,
      );
    }
    expect(result.convertedCount, `conversions for id ${materialId}`).toBe(0);
    expect(result.revertedCount, `reversions for id ${materialId}`).toBe(0);
  }
});

test("a marsh that stands dry for a full in-game day turns back into grass", () => {
  const surface = surfaceFor(MATERIAL_TYPE_IDS.marsh);

  const result = integrateWetMemory(waterAt(0.0), surface, DAY, DAY);

  expect(result.revertedCount).toBe(TEXELS);
  expect(result.convertedCount).toBe(0);
  expect(result.changed).toBe(true);
  for (let texel = 0; texel < TEXELS; texel++) {
    expect(materialAt(surface, texel)).toBe(MATERIAL_TYPE_IDS.grass);
    expect(dryMemoryAt(surface, texel)).toBe(0.0);
  }
});

test("a marsh banks dry days only while it actually stands dry; water restarts the streak", () => {
  const surface = surfaceFor(MATERIAL_TYPE_IDS.marsh);

  // Seven tenths of a dry day banks to the nearest step: round(0.7 * 32) / 32 = 22 / 32.
  integrateWetMemory(waterAt(0.0), surface, 0.7 * DAY, DAY);
  expect(materialAt(surface, 0)).toBe(MATERIAL_TYPE_IDS.marsh);
  expect(dryMemoryAt(surface, 0)).toBe(22 / 32);

  // A film of standing water breaks the streak and restarts it from nothing...
  integrateWetMemory(waterAt(0.05), surface, 0.5 * DAY, DAY);
  expect(dryMemoryAt(surface, 0)).toBe(0.0);

  // ...and a half-day dry streak, re-run after the break, is still no full day.
  const result = integrateWetMemory(waterAt(0.0), surface, 0.5 * DAY, DAY);
  expect(result.revertedCount).toBe(0);
  expect(materialAt(surface, 0)).toBe(MATERIAL_TYPE_IDS.marsh);
  expect(dryMemoryAt(surface, 0)).toBe(0.5);
});

test("a marsh that converted from grass starts its dry history from nothing", () => {
  const surface = surfaceFor(MATERIAL_TYPE_IDS.grass);

  // One full wet day flips the sward to fen, with no dry history to carry in.
  integrateWetMemory(waterAt(0.05), surface, DAY, DAY);
  expect(materialAt(surface, 0)).toBe(MATERIAL_TYPE_IDS.marsh);
  expect(dryMemoryAt(surface, 0)).toBe(0.0);

  // Nine tenths of a dry day is not a full day: the fen holds.
  integrateWetMemory(waterAt(0.0), surface, 0.9 * DAY, DAY);
  expect(materialAt(surface, 0)).toBe(MATERIAL_TYPE_IDS.marsh);
  // round(0.9 * 32) / 32 = 29 / 32.
  expect(dryMemoryAt(surface, 0)).toBe(29 / 32);

  // One more tenth tops the bank to a full dry day, and the fen gives way back to a sward.
  const result = integrateWetMemory(waterAt(0.0), surface, 0.1 * DAY, DAY);
  expect(result.revertedCount).toBe(TEXELS);
  expect(materialAt(surface, 0)).toBe(MATERIAL_TYPE_IDS.grass);
  expect(dryMemoryAt(surface, 0)).toBe(0.0);
});

test("a marsh that floods away keeps the landscape's memory of the flood", () => {
  const surface = surfaceFor(MATERIAL_TYPE_IDS.marsh);

  // Stand the fen under water for a full day so its wetness memory banks to full...
  integrateWetMemory(waterAt(0.05), surface, DAY, DAY);
  expect(memoryAt(surface, 0)).toBe(1.0);

  // ...then let it dry out for a full day. It reverts to grass, but the wetness
  // memory is the landscape's, not the label's, so the sward keeps the banked
  // flood: 1.0 * e^(-1.4) ≈ 0.2466, which rounds to 8 / 32.
  const result = integrateWetMemory(waterAt(0.0), surface, DAY, DAY);
  expect(result.revertedCount).toBe(TEXELS);
  expect(materialAt(surface, 0)).toBe(MATERIAL_TYPE_IDS.grass);
  expect(memoryAt(surface, 0)).toBe(8 / 32);
  // And the remainder of the bank is below the conversion threshold, so the sward
  // does not re-marshal on the next check.
  const idle = integrateWetMemory(waterAt(0.0), surface, DAY, DAY);
  expect(idle.convertedCount).toBe(0);
  expect(materialAt(surface, 0)).toBe(MATERIAL_TYPE_IDS.grass);
});

test("a marsh standing under water all day is a no-op once its memories have settled", () => {
  const surface = surfaceFor(MATERIAL_TYPE_IDS.marsh);

  integrateWetMemory(waterAt(0.05), surface, DAY, DAY);

  // Wet memory full, dry memory reset to nothing: neither moves, so no upload.
  const idle = integrateWetMemory(waterAt(0.05), surface, DAY, DAY);
  expect(idle.changed).toBe(false);
  expect(idle.convertedCount).toBe(0);
  expect(idle.revertedCount).toBe(0);
});

test("a marsh keeps drinking and stays a marsh", () => {
  const surface = surfaceFor(MATERIAL_TYPE_IDS.marsh);

  const result = integrateWetMemory(waterAt(0.05), surface, 5 * DAY, DAY);

  expect(result.convertedCount).toBe(0);
  for (let texel = 0; texel < TEXELS; texel++) {
    expect(materialAt(surface, texel)).toBe(MATERIAL_TYPE_IDS.marsh);
    expect(memoryAt(surface, texel)).toBe(1.0);
  }
});

test("a dry, clean cell neither banks nor forces an upload", () => {
  const surface = surfaceFor(MATERIAL_TYPE_IDS.grass);

  const result = integrateWetMemory(waterAt(0.0), surface, DAY, DAY);

  expect(result.changed).toBe(false);
  expect(result.convertedCount).toBe(0);
  expect(memoryAt(surface, 0)).toBe(0.0);
});

test("the standing-water threshold, not a sliver of film, decides what banks", () => {
  const shallow = surfaceFor(MATERIAL_TYPE_IDS.grass);
  integrateWetMemory(waterAt(0.0099), shallow, DAY, DAY);
  expect(memoryAt(shallow, 0)).toBe(0.0);

  const deep = surfaceFor(MATERIAL_TYPE_IDS.grass);
  integrateWetMemory(waterAt(0.01), deep, DAY, DAY);
  expect(memoryAt(deep, 0)).toBe(1.0);
});

test("stored memory sits on the quantum grid of steps of a day", () => {
  const surface = surfaceFor(MATERIAL_TYPE_IDS.grass);

  integrateWetMemory(waterAt(0.05), surface, DAY * (5 / 32), DAY);

  // Five steps of a day, stored exactly: 5 / 32 is a binary fraction, so the
  // round-trip through the grid lands on it.
  expect(memoryAt(surface, 0)).toBe(5 / 32);
});

test("the memory speaks in days regardless of how long a day is", () => {
  const shortDaySurface = surfaceFor(MATERIAL_TYPE_IDS.grass);
  const longDaySurface = surfaceFor(MATERIAL_TYPE_IDS.grass);

  // Half of a short day is the same fraction as half of a long day.
  integrateWetMemory(waterAt(0.05), shortDaySurface, 2, 4);
  integrateWetMemory(waterAt(0.05), longDaySurface, 5, 10);

  expect(memoryAt(shortDaySurface, 0)).toBe(memoryAt(longDaySurface, 0));
  expect(memoryAt(shortDaySurface, 0)).toBe(0.5);
});

test("a banked memory over the threshold converts the manager's grass when water returns", () => {
  const surface = createSurfaceMaterialTexture(8, TERRAIN_SIZE);
  const data = surface.getRawData();

  // getMaterialAtPosition maps the grid centre to texel (3, 3) of the 8 x 8 grid.
  const channel = (3 * 8 + 3) * 4;
  data[channel + 1] = 1.0;

  const water = new Float32Array(8 * 8 * 4);
  for (let texel = 0; texel < 8 * 8; texel++) {
    water[texel * 4] = 0.05;
  }

  const result = integrateWetMemory(water, data, 0.1 * DAY, DAY);
  expect(result.convertedCount).toBe(1);
  expect(
    surface.getMaterialAtPosition(TERRAIN_SIZE / 2, TERRAIN_SIZE / 2),
  ).toBe("marsh");
});

test("painting resets the wetness memory of the cells it reaches", () => {
  const surface = createSurfaceMaterialTexture(8, TERRAIN_SIZE);
  const data = surface.getRawData();

  const channel = (3 * 8 + 3) * 4;
  data[channel + 1] = 1.0;

  surface.paint(TERRAIN_SIZE / 2, TERRAIN_SIZE / 2, "bareDirt", 20);

  expect(data[channel + 1]).toBe(0.0);
  expect(
    surface.getMaterialAtPosition(TERRAIN_SIZE / 2, TERRAIN_SIZE / 2),
  ).toBe("bareDirt");
});

test("painting resets the dryness memory of the cells it reaches", () => {
  const surface = createSurfaceMaterialTexture(8, TERRAIN_SIZE);
  const data = surface.getRawData();

  const channel = (3 * 8 + 3) * 4;
  data[channel + 2] = 0.75;

  surface.paint(TERRAIN_SIZE / 2, TERRAIN_SIZE / 2, "marsh", 20);

  expect(data[channel + 2]).toBe(0.0);
});

test("clearing the landscape wipes both memories with the rest", () => {
  const surface = createSurfaceMaterialTexture(8, TERRAIN_SIZE);
  const data = surface.getRawData();

  data[(3 * 8 + 3) * 4 + 1] = 1.0;
  data[(3 * 8 + 3) * 4 + 2] = 0.6;
  data[(5 * 8 + 2) * 4 + 1] = 0.5;

  surface.clear();

  for (let index = 0; index < data.length; index += 4) {
    expect(data[index + 1]).toBe(0.0);
    expect(data[index + 2]).toBe(0.0);
  }
});

test("markNeedsUpdate bumps the texture version after an in-place edit", () => {
  const surface = createSurfaceMaterialTexture(8, TERRAIN_SIZE);
  const texture = surface.getTexture();

  // three r185's Texture.needsUpdate is a setter that bumps the version the renderer
  // compares on re-upload, so the test asserts on the version rather than the flag.
  const versionBefore = texture.version;
  surface.getRawData()[4 + 1] = 0.5;
  surface.markNeedsUpdate();

  expect(texture.version).toBe(versionBefore + 1);
});
