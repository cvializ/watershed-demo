import * as THREE from "three";

import { logger } from "@/utils/logger";

/**
 * Every paintable surface material, in the order of the ids below.
 *
 * The type is derived from this list, so adding an entry here forces every `Record<SurfaceMaterialType, …>` below
 * to gain a matching row - instead of a new material silently being answered with whatever the last case returned.
 */
const SURFACE_MATERIAL_TYPES = [
  "bareDirt",
  "grass",
  "rocks",
  "cultivated",
  "fallow",
  "forest",
  "marsh",
] as const;

export type SurfaceMaterialType = (typeof SURFACE_MATERIAL_TYPES)[number];

// Material properties that affect water flow simulation.
type MaterialProperties = {
  /** Infiltration rate: how quickly water soaks into the ground (0-1) */
  infiltrationRate: number;

  /** Friction coefficient: how much the material slows water flow (higher = slower) */
  frictionCoefficient: number;

  /**
   * Visual color for the material.
   *
   * This is the swatch and the average tone, not necessarily the whole render: cultivated is a
   * standing crop, so src/shaders/water-visualization.frag draws it from the wind the weather pane
   * sets, around that tone.
   */
  color: [number, number, number];
};

// Material type to properties mapping.
const MATERIAL_PROPERTIES: Record<SurfaceMaterialType, MaterialProperties> = {
  bareDirt: {
    infiltrationRate: 0.5, // Moderate absorption
    frictionCoefficient: 1.0, // Normal flow speed
    color: [0.4, 0.3, 0.2], // Brownish
  },
  grass: {
    infiltrationRate: 0.8, // High absorption (grass soaks up water)
    frictionCoefficient: 1.3, // Higher friction (slows water down)
    color: [0.2, 0.6, 0.2], // Green
  },
  rocks: {
    infiltrationRate: 0.2, // Low absorption (water runs off)
    frictionCoefficient: 0.8, // Lower friction (faster flow on smooth rocks)
    color: [0.5, 0.5, 0.6], // Grayish
  },
  cultivated: {
    // Drilled crop over tilled ground: a standing crop still gets in the water's way and a loosened seedbed
    // still drinks, but neither is as effective as an unbroken sward.
    infiltrationRate: 0.65,
    frictionCoefficient: 1.15,
    // Light yellow (a crop field seen from above). This is the swatch and the average tone only:
    // the land itself is drawn by cropColor in src/shaders/water-visualization.frag, which runs the
    // field through darker and paler tones as gusts driven by the wind in the weather pane cross it,
    // so the standing grain keeps moving.
    color: [0.86, 0.8, 0.4],
  },
  fallow: {
    // Rested ground: stubble and weed regrowth over soil nobody is turning over any more, so it sits
    // between a sward and bare earth - closer to bare earth.
    infiltrationRate: 0.55,
    frictionCoefficient: 1.05,
    color: [0.55, 0.42, 0.12], // Dark yellow (stubble on dry, rested soil)
  },
  forest: {
    // Woodland: a canopy, an understorey and a duff layer over rooted ground nobody has turned over. Nothing
    // here is compacted, and nothing here is smooth, so rain finds root channels to soak down through while
    // overland flow has to push through litter, bramble and trunks to get anywhere - the slowest, thirstiest
    // surface short of a reedbed, and the one a storm has the least chance of cutting into among the dry grounds.
    infiltrationRate: 0.9, // Best absorption among the dry grounds: deeper roots and a litter mat beat a sward
    frictionCoefficient: 1.6, // Slowest flow on dry ground: canopy, undergrowth and rough duff all block the way
    color: [0.04, 0.18, 0.06], // Dark green (a stand of trees seen from above)
  },
  marsh: {
    // Fen/reedbed: dense sedge and reed over waterlogged peat and muck, crossed by rhizome mats, root channels
    // and burrows and never once turned over or compacted. Two things about it are worth being clear-eyed over.
    // It stays wet - not because it drinks slowly, but because the catchment above it and the seepage under it
    // deliver water faster than even this mat can pass it, so a marsh is the thirstiest ground in the table AND
    // the one you are most likely to see standing in water. And it resists being cut because the bed is a single
    // matted, cohesive thing rather than loose soil: roots hold the surface down against a channel's shear.
    infiltrationRate: 0.95, // Best in the table: an aerated peat and root mat that nothing has ever compacted
    frictionCoefficient: 1.8, // Slowest in the table: a stand of reed and sedge the water has to push through
    color: [0.28, 0.38, 0.22], // Dull reed green (a fen seen from above, greyer and browner than a sward)
  },
};

// Material type to numeric ID mapping for shader usage.
// The infiltration, friction and erodibility tables key off these ids with thresholds halfway between
// them, so a new id needs a new threshold in each of those tables. Exported so CPU-side readers (see
// src/terrain/surfaceEvolution.ts) key off the same table the shaders repeat as literals.
export const MATERIAL_TYPE_IDS: Record<SurfaceMaterialType, number> = {
  bareDirt: 0.0,
  grass: 1.0,
  rocks: 2.0,
  cultivated: 3.0,
  fallow: 4.0,
  forest: 5.0,
  marsh: 6.0,
};

/**
 * The material a stored id resolves to.
 *
 * Ids are discrete, so an exact hit is the normal case; taking the nearest known id rather than the last case in
 * an if-chain means a hand-edited save file holding, say, 2.7 gets the nearest real material instead of whatever
 * the fallback happened to be.
 */
const materialTypeForId = (materialId: number): SurfaceMaterialType =>
  SURFACE_MATERIAL_TYPES.reduce((closest, candidate) =>
    Math.abs(MATERIAL_TYPE_IDS[candidate] - materialId) <
    Math.abs(MATERIAL_TYPE_IDS[closest] - materialId)
      ? candidate
      : closest,
  );

/**
 * Surface material texture manager.
 * Handles creation and painting of surface material textures.
 */
export type SurfaceMaterialTexture = {
  /**
   * Paint a material on the terrain.
   * @param x - X coordinate in world space (0 to terrainSize)
   * @param y - Y coordinate in world space (0 to terrainSize)
   * @param materialType - Type of material to paint
   * @param radius - Brush radius in world units
   */
  paint: (
    x: number,
    y: number,
    materialType: SurfaceMaterialType,
    radius: number,
  ) => void;

  /**
   * Clear all materials and reset to bare dirt.
   */
  clear: () => void;

  /**
   * Get the surface material texture.
   */
  getTexture: () => THREE.Texture;

  /**
   * Get the backing RGBA data array (R material id, G wetness memory, B dryness memory, A alpha).
   * Callers may edit it in place, then call markNeedsUpdate to upload the change.
   */
  getRawData: () => Float32Array;

  /**
   * Flag the texture dirty after an in-place edit of the array getRawData returns.
   */
  markNeedsUpdate: () => void;

  /**
   * Get the material properties for a specific type.
   */
  getMaterialProperties: (
    materialType: SurfaceMaterialType,
  ) => MaterialProperties;

  /**
   * Get the material type at a specific world position.
   * @param x - X coordinate in world space (0 to terrainSize)
   * @param y - Y coordinate in world space (0 to terrainSize)
   * @returns The material type at that position
   */
  getMaterialAtPosition: (x: number, y: number) => SurfaceMaterialType;

  /**
   * Save the surface material texture to localStorage.
   * @param key - Storage key (default: "terrainSurfaceMaterials")
   * @returns true if successful, false otherwise
   */
  save: (key?: string) => boolean;

  /**
   * Load the surface material texture from localStorage.
   * @param key - Storage key (default: "terrainSurfaceMaterials")
   * @returns true if successful, false if no saved data found
   */
  load: (key?: string) => boolean;

  /**
   * Export surface material data as a JSON object.
   * @returns JSON object containing material data
   */
  exportToJson: () => string;

  /**
   * Import surface material data from a JSON object.
   * @param jsonData - JSON string containing material data
   * @returns true if successful, false otherwise
   */
  importFromJson: (jsonData: string) => boolean;
};

/**
 * Creates a surface material texture for terrain painting.
 * The texture stores material type information that affects water flow simulation.
 *
 * Texture format:
 * - R channel: Material type ID (0.0 = bareDirt, 1.0 = grass, 2.0 = rocks, 3.0 = cultivated,
 *   4.0 = fallow, 5.0 = forest, 6.0 = marsh)
 * - G channel: Wetness memory - in-game days of standing water this texel has banked, 0..1.
 *   Filled by src/terrain/surfaceEvolution.ts from the simulation's water field, and what turns a
 *   grassed texel into marsh once a full day has stood wet there. Painting resets it; it rides
 *   every save path because they all carry the four channels.
 * - B channel: Dryness memory - in-game days a marshed texel has stood dry in a row, 0..1.
 *   Filled by the same module and what turns a marshed texel back into grass once a full day has
 *   passed dry there; a film of standing water resets it. Painting resets it too; like G it rides
 *   every save path. Shaders never read G or B - the material tables key off R alone - so both
 *   memories evolve without touching the render.
 * - A channel: Alpha (always 1.0)
 *
 * The ids are consecutive integers because every table that keys off them (friction in water-velocity.frag,
 * infiltration in water-height.frag, erodibility and deposition in sediment-flow.frag) resolves an id with a
 * `< n + 0.5` chain, so a new material needs the next integer plus a matching threshold in each of those.
 *
 * @param size - Texture resolution (should match simulation grid size)
 * @param terrainSize - Physical size of the terrain in world units
 */
export const createSurfaceMaterialTexture = (
  size: number,
  terrainSize: number,
): SurfaceMaterialTexture => {
  // Create data array (RGBA float32)
  const data = new Float32Array(size * size * 4);

  // Initialize with grass (material type ID = 1.0)
  for (let i = 0; i < size * size; i++) {
    data[i * 4 + 0] = MATERIAL_TYPE_IDS.grass; // R: material type
    data[i * 4 + 1] = 0.0; // G: wetness memory
    data[i * 4 + 2] = 0.0; // B: dryness memory
    data[i * 4 + 3] = 1.0; // A: alpha
  }

  // Create texture
  const texture = new THREE.DataTexture(
    data,
    size,
    size,
    THREE.RGBAFormat,
    THREE.FloatType,
  );
  texture.needsUpdate = true;

  // Convert world coordinates to texture UV
  const worldToUV = (x: number, y: number): { u: number; v: number } => {
    const u = x / terrainSize;
    const v = 1.0 - y / terrainSize; // Flip Y to match terrain coordinates
    return { u, v };
  };

  return {
    paint: (
      x: number,
      y: number,
      materialType: SurfaceMaterialType,
      radius: number,
    ): void => {
      const { u, v } = worldToUV(x, y);
      const materialId = MATERIAL_TYPE_IDS[materialType];

      // Paint in a circular brush
      const radiusPixels = (radius / terrainSize) * size;
      const radiusSquared = radiusPixels * radiusPixels;

      const centerX = u * (size - 1);
      const centerY = v * (size - 1);

      for (let py = 0; py < size; py++) {
        for (let px = 0; px < size; px++) {
          const dx = px - centerX;
          const dy = py - centerY;
          const distanceSquared = dx * dx + dy * dy;

          if (distanceSquared <= radiusSquared) {
            // Discrete painting: directly set the material ID with no blending
            const index = py * size + px;
            data[index * 4 + 0] = materialId;
            // A painted stroke re-establishes the ground, so both of its histories restart from
            // nothing: without the wetness reset, re-swarding a permanently wet cell would
            // re-marshal it on the very next evolution check, and without the dryness reset a
            // repainted marsh would re-grass before it has stood dry for a day of its own
            // (see src/terrain/surfaceEvolution.ts).
            data[index * 4 + 1] = 0.0;
            data[index * 4 + 2] = 0.0;
          }
        }
      }

      texture.needsUpdate = true;
    },

    clear: (): void => {
      for (let i = 0; i < size * size; i++) {
        data[i * 4 + 0] = MATERIAL_TYPE_IDS.grass;
        data[i * 4 + 1] = 0.0;
        data[i * 4 + 2] = 0.0;
        data[i * 4 + 3] = 1.0;
      }
      texture.needsUpdate = true;
    },

    getTexture: (): THREE.Texture => {
      return texture;
    },

    getRawData: (): Float32Array => {
      return data;
    },

    markNeedsUpdate: (): void => {
      texture.needsUpdate = true;
    },

    getMaterialProperties: (type: SurfaceMaterialType): MaterialProperties => {
      return MATERIAL_PROPERTIES[type];
    },

    getMaterialAtPosition: (x: number, y: number): SurfaceMaterialType => {
      // Convert world coordinates to texture UV
      const u = x / terrainSize;
      const v = 1.0 - y / terrainSize; // Flip Y

      // Clamp to valid range
      const clampedU = Math.max(0, Math.min(1, u));
      const clampedV = Math.max(0, Math.min(1, v));

      // Convert to pixel coordinates
      const pixelX = Math.floor(clampedU * (size - 1));
      const pixelY = Math.floor(clampedV * (size - 1));

      // Get material ID from data array
      const index = pixelY * size + pixelX;
      const materialId = data[index * 4 + 0];

      // Resolve it against the id table: exact for anything painted, nearest for anything else
      return materialTypeForId(materialId);
    },

    save: (key: string = "terrainSurfaceMaterials"): boolean => {
      try {
        const exportData = {
          size,
          terrainSize,
          data: Array.from(data),
        };
        const jsonString = JSON.stringify(exportData);
        localStorage.setItem(key, jsonString);
        return true;
      } catch (error) {
        logger.error(`Failed to save surface materials: ${error}`);
        return false;
      }
    },

    load: (key: string = "terrainSurfaceMaterials"): boolean => {
      try {
        const jsonString = localStorage.getItem(key);
        if (!jsonString) {
          return false;
        }

        const importData = JSON.parse(jsonString) as {
          size: number;
          terrainSize: number;
          data: number[];
        };

        // Validate imported data
        if (
          importData.size !== size ||
          importData.terrainSize !== terrainSize ||
          !Array.isArray(importData.data)
        ) {
          logger.error("Invalid surface material data format");
          return false;
        }

        // Restore data array
        for (let i = 0; i < size * size * 4; i++) {
          data[i] = importData.data[i] ?? 0;
        }

        texture.needsUpdate = true;
        return true;
      } catch (error) {
        logger.error(`Failed to load surface materials: ${error}`);
        return false;
      }
    },

    exportToJson: (): string => {
      const exportData = {
        size,
        terrainSize,
        data: Array.from(data),
      };
      return JSON.stringify(exportData, null, 2);
    },

    importFromJson: (jsonData: string): boolean => {
      try {
        const importData = JSON.parse(jsonData) as {
          size: number;
          terrainSize: number;
          data: number[];
        };

        // Validate imported data
        if (
          importData.size !== size ||
          importData.terrainSize !== terrainSize ||
          !Array.isArray(importData.data)
        ) {
          logger.error("Invalid surface material data format");
          return false;
        }

        // Restore data array
        for (let i = 0; i < size * size * 4; i++) {
          data[i] = importData.data[i] ?? 0;
        }

        texture.needsUpdate = true;
        return true;
      } catch (error) {
        logger.error(`Failed to import surface materials: ${error}`);
        return false;
      }
    },
  };
};
