import * as THREE from "three";

import type { TerrainHeightEditor } from "@/gpu/waterFlowSimulation/variables/createTerrainHeightEditing";

import { getMesh, MeshEnum } from "@/scene/resources/mesh";
import { TERRAIN_HALF_SIZE } from "@/terrain/constants";
import { logger } from "@/utils/logger";

const heightMapSize = 512;

/**
 * Frames between terrain mesh rebuilds.
 *
 * The simulation height field changes every frame, so a fixed cadence is the
 * simplest safe throttle: rebuilding every fourth frame (~15 Hz at 60 fps)
 * keeps erosion and painted bumps visibly in step while skipping the
 * synchronous GPU readback, the full-vertex loop and the normal recompute on
 * the frames in between.
 */
export const TERRAIN_REBUILD_INTERVAL_FRAMES = 4;

/**
 * The subset of THREE.WebGLRenderer the rebuild needs: a synchronous
 * height-map readback. Narrowing the parameter keeps the update callable from a
 * unit test without a GL context.
 */
type TerrainHeightMapReader = {
  readRenderTargetPixels: (
    renderTarget: THREE.WebGLRenderTarget,
    x: number,
    y: number,
    width: number,
    height: number,
    buffer: Float32Array,
  ) => void;
};

/**
 * The position/uv attributes of a geometry, which may be plain or interleaved.
 * Both expose `array`, `count`, `getX/getY`, `setZ` and `needsUpdate`.
 */
type TerrainVertexAttribute =
  | THREE.BufferAttribute
  | THREE.InterleavedBufferAttribute;

/**
 * Scratch buffers reused across rebuilds.
 *
 * `pixelData` is the 512² readback target; `appliedHeights` is the last vertex
 * height written into the mesh, used to tell a changed rebuild from an unchanged
 * one so normals are only recomputed when needed. Both are keyed to the live
 * geometry, so a geometry swap resets them.
 */
type TerrainUpdateScratch = {
  positionsArray: Float32Array;
  pixelData: Float32Array;
  appliedHeights: Float32Array;
};

let scratch: TerrainUpdateScratch | null = null;
let hasAppliedHeights = false;
let framesSinceRebuild = 0;

/**
 * Reset the module-level rebuild scratch and cadence. Intended for tests and for
 * a fresh geometry after load.
 */
export const resetTerrainGeometryUpdateState = (): void => {
  scratch = null;
  hasAppliedHeights = false;
  framesSinceRebuild = 0;
};

/**
 * Return the scratch for a geometry, allocating it once. A new positions array
 * (geometry swap) discards the previous scratch so the first rebuild writes every
 * vertex.
 */
const ensureScratch = (
  positions: TerrainVertexAttribute,
): TerrainUpdateScratch => {
  const positionsArray = positions.array as Float32Array;

  if (scratch && scratch.positionsArray === positionsArray) {
    return scratch;
  }

  scratch = {
    positionsArray,
    pixelData: new Float32Array(heightMapSize * heightMapSize * 4),
    appliedHeights: new Float32Array(positions.count),
  };
  hasAppliedHeights = false;
  framesSinceRebuild = 0;

  return scratch;
};

/**
 * Advance the rebuild cadence by one frame. Returns true on the frame the
 * rebuild is due.
 */
const rebuildIsDue = (): boolean => {
  framesSinceRebuild++;
  if (framesSinceRebuild >= TERRAIN_REBUILD_INTERVAL_FRAMES) {
    framesSinceRebuild = 0;
    return true;
  }
  return false;
};

/**
 * Write the sampled height field (plus the user-painted offset) into the
 * geometry vertices. Returns whether any vertex height actually changed, so the
 * caller can skip the normal recompute on an unchanged rebuild.
 */
const writeVertexHeights = (
  state: TerrainUpdateScratch,
  positions: TerrainVertexAttribute,
  uvs: TerrainVertexAttribute,
  terrainHeightEditor: TerrainHeightEditor | null,
): boolean => {
  const appliedHeights = state.appliedHeights;
  const forceWrite = !hasAppliedHeights;
  let changed = forceWrite;

  for (let i = 0; i < positions.count; i++) {
    // Use the geometry's UV attributes directly (0-1 range).
    const uvX = uvs.getX(i);
    const uvY = uvs.getY(i);

    // GPUComputationRenderer stores the height map with a bottom-left origin,
    // matching PlaneGeometry UVs and readRenderTargetPixels, so no Y flip is
    // needed.
    const texX = Math.floor(uvX * heightMapSize);
    const texY = Math.floor(uvY * heightMapSize);

    // Clamp to bounds.
    const clampedX = Math.max(0, Math.min(heightMapSize - 1, texX));
    const clampedY = Math.max(0, Math.min(heightMapSize - 1, texY));

    // Read height from pixel data (R channel).
    const index = clampedY * heightMapSize + clampedX;
    const heightValue = state.pixelData[index * 4];

    // The terrain plane is rotated -PI/2 around X: world x = local x,
    // world z = -local y, so terrain coordinates (the space paint strokes use)
    // are (local x + half, -local y + half).
    const localX = positions.getX(i);
    const localY = positions.getY(i);
    const terrainEdit = terrainHeightEditor
      ? terrainHeightEditor.getEditAt(
          localX + TERRAIN_HALF_SIZE,
          -localY + TERRAIN_HALF_SIZE,
        )
      : 0;

    const finalHeight = heightValue + terrainEdit;

    if (forceWrite || finalHeight !== appliedHeights[i]) {
      appliedHeights[i] = finalHeight;
      positions.setZ(i, finalHeight);
      changed = true;
    }
  }

  hasAppliedHeights = true;
  return changed;
};

/**
 * Update terrain mesh geometry vertices by reading from GPU render target.
 * This ensures wireframe follows actual eroded terrain contours.
 *
 * The readback is a synchronous GPU stall and the rebuild is a full-vertex loop
 * plus a normal recompute, so the work is throttled to one rebuild per
 * `TERRAIN_REBUILD_INTERVAL_FRAMES` frames (see that constant) and the pixel
 * buffer is allocated once and reused. An unchanged rebuild also skips the
 * normal recompute.
 *
 * The user-painted height offset (keyboard H/J brush) is added on top of each
 * sampled GPU height, so the mesh shows painted bumps that the simulation never
 * overwrites: the edit layer lives CPU-side and is re-applied every rebuild.
 * Vertex terrain coordinates use the same mapping as the paint strokes
 * (terrain coord = local plane coord offset by half the terrain size), so
 * strokes land under the cursor and stay where they were painted.
 *
 * @returns whether a rebuild happened this call.
 */
export const updateTerrainGeometryFromRenderTarget = (
  renderTarget: THREE.WebGLRenderTarget,
  renderer: TerrainHeightMapReader,
  terrainHeightEditor: TerrainHeightEditor | null = null,
): boolean => {
  const terrainMesh = getMesh(MeshEnum.Terrain);
  const wireframeOverlay = getMesh(MeshEnum.TerrainWireframeOverlay);

  if (!terrainMesh || !wireframeOverlay) {
    return false;
  }

  if (!rebuildIsDue()) {
    return false;
  }

  const geometry = terrainMesh.geometry as THREE.BufferGeometry;
  const positions = geometry.attributes.position;
  const uvs = geometry.attributes.uv;

  const state = ensureScratch(positions);

  try {
    renderer.readRenderTargetPixels(
      renderTarget,
      0,
      0,
      heightMapSize,
      heightMapSize,
      state.pixelData,
    );
  } catch (error) {
    logger.warn(
      `[terrain:update] Failed to read render target: ${String(error)}`,
    );
    return false;
  }

  const changed = writeVertexHeights(
    state,
    positions,
    uvs,
    terrainHeightEditor,
  );

  if (changed) {
    positions.needsUpdate = true;
    geometry.computeVertexNormals();
  }

  logger.debug(
    { updated: positions.count },
    "[terrain:update] Mesh geometry updated from GPU render target",
  );

  return true;
};
