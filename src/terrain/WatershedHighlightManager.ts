import * as THREE from "three";

import type { GameWorldContext } from "@/context";
import { getGameResources } from "@/resources";

import {
  createWatershedArrowOverlay,
  createWatershedOverlay,
  setWatershedMask,
  setWatershedArrows,
} from "@/scene/resources/meshes/watershedOverlay";
import {
  type DrainageNetwork,
  createDrainageNetwork,
  traceWatershedDistanceFromPoints,
} from "@/terrain/computeWatershed";
import {
  buildHeightGrid,
  getCellIndexAtWorld,
  getCellIndicesInCircleAtWorld,
  type TerrainHeightGrid,
} from "@/terrain/terrainHeightGrid";

/**
 * Configuration handed to the manager by the React UI each frame.
 */
export type WatershedConfig = {
  /** Show the watershed highlight under the cursor. */
  enabled: boolean;
};

/**
 * Radius, in world units, of the disc of pour points traced around the
 * cursor. At the terrain's 161×161 grid, where one cell covers 0.25 units
 * (about 37 m of real ground), this is a radius of 12 cells: the highlight
 * then covers a whole drainage basin rather than the hairline traced from the
 * single cell under the mouse.
 */
const POUR_CIRCLE_RADIUS = 3;

/**
 * Number of flow-network hops over which the highlight fades from full to
 * its floor. Cells on the pour points get full intensity; each hop further
 * back along the drainage network loses `1 / HIGHLIGHT_FADE_STEPS` of it,
 * until a cell more than 120 hops upstream of the cursor's disc of pour
 * points sits at the floor. This is path distance over the landscape, not
 * straight-line distance, so windings along a valley fade together.
 */
const HIGHLIGHT_FADE_STEPS = 120;

/**
 * Highlight intensity kept by every cell inside the traced watershed, no
 * matter how far up the drainage network it sits, so the whole catchment
 * stays visibly highlighted (at reduced strength) instead of running out
 * entirely at the fade distance.
 */
const HIGHLIGHT_FLOOR_INTENSITY = 0.45;

/**
 * Traces and displays the watershed (contributing area) drained by whatever
 * disc of terrain sits around the mouse.
 *
 * It keeps its own pointer tracking (independent of terrain painting), so the
 * highlight follows the cursor whether or not painting is enabled.
 */
export type WatershedHighlightManager = {
  /**
   * Wire up camera, terrain mesh/geometry, and the highlight overlay.
   * Idempotent for the same terrain geometry, so it is safe to call every
   * frame; a geometry swap rebuilds a single fresh overlay.
   */
  initialize: (params: {
    camera: THREE.Camera;
    terrainMesh: THREE.Mesh;
    scene: THREE.Scene;
  }) => void;

  /** Push UI config into the manager. */
  updateFromUI: (config: WatershedConfig) => void;

  /** Recompute the highlight for the current pointer, if needed. */
  update: () => void;

  /** True when the highlight is currently shown. */
  isHighlighting: () => boolean;
};

/** True when two height grids hold exactly the same values. */
const sameHeights = (first: Float32Array, second: Float32Array): boolean => {
  if (first.length !== second.length) {
    return false;
  }
  for (let index = 0; index < first.length; index++) {
    if (first[index] !== second[index]) {
      return false;
    }
  }
  return true;
};

/**
 * Get the world's watershed highlight manager, or `null` before it is created.
 */
export const getWatershedHighlightManager = (
  world: GameWorldContext,
): WatershedHighlightManager | null =>
  getGameResources(world).watershedHighlightManager;

/**
 * Pointer position in client pixels, tracked by a single global `mousemove`
 * listener (module-level so a recreated manager never stacks extra listeners).
 */
let lastPointerClientX = 0;
let lastPointerClientY = 0;
let hasPointer = false;

if (typeof window !== "undefined") {
  window.addEventListener(
    "mousemove",
    (event: MouseEvent) => {
      lastPointerClientX = event.clientX;
      lastPointerClientY = event.clientY;
      hasPointer = true;
    },
    { passive: true },
  );
}

/**
 * Get the world's manager, or create one (idempotent).
 */
export const createWatershedHighlightManager = (
  world: GameWorldContext,
): WatershedHighlightManager => {
    const resources = getGameResources(world);
    if (resources.watershedHighlightManager) {
      return resources.watershedHighlightManager;
    }

    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();

    const config: WatershedConfig = { enabled: false };
    let camera: THREE.Camera | null = null;
    let terrainMesh: THREE.Mesh | null = null;
    let overlay: THREE.Mesh | null = null;
    let arrow: THREE.LineSegments | null = null;

    // Cached grid + working buffers, rebuilt only when the terrain geometry
    // instance changes (e.g. on load). `heights`/`distance`/`intensity` are
    // reused each frame.
    let grid: TerrainHeightGrid | null = null;
    let heights: Float32Array = new Float32Array(0);
    let distance: Float32Array = new Float32Array(0);
    let intensity: Float32Array = new Float32Array(0);

    // Cached drainage network (flow directions over both the authored surface
    // and the pit-filled one) plus the exact height grid it was traced from,
    // so the network is rebuilt only when painted/eroded edits change the
    // terrain, and just re-traced as the cursor moves between cells.
    let network: DrainageNetwork | null = null;
    let networkHeights: Float32Array | null = null;

    // Cached watershed result: when the cursor stays on the same cell, reuse
    // the traced distance array instead of re-tracing and re-copying into
    // Three.js.
    let lastWatershedCell = -2;

    // Cell currently under the cursor, to skip recomputation while parked. It
    // also fixes the disc of pour points, which is derived from that cell.
    let lastCell = -2;

    const manager: WatershedHighlightManager = {
      initialize: ({
        camera: cam,
        terrainMesh: mesh,
        scene,
      }: {
        camera: THREE.Camera;
        terrainMesh: THREE.Mesh;
        scene: THREE.Scene;
      }): void => {
        camera = cam;
        terrainMesh = mesh;

        // Only (re)build the overlay/arrow + grid when the geometry changes.
        const currentGeometry = mesh.geometry;
        if (overlay && arrow && grid && overlay.geometry === currentGeometry) {
          return;
        }

        // Drop any previous overlay/arrow so nothing stale lingers.
        if (overlay) {
          scene.remove(overlay);
        }
        if (arrow) {
          scene.remove(arrow);
        }

        const built = buildHeightGrid(currentGeometry);
        if (!built) {
          overlay = null;
          arrow = null;
          grid = null;
          return;
        }

        grid = built;
        heights = new Float32Array(built.heights.length);
        distance = new Float32Array(built.heights.length);
        intensity = new Float32Array(built.heights.length);
        network = null;
        networkHeights = null;
        lastWatershedCell = -2;
        lastCell = -2;

        overlay = createWatershedOverlay(currentGeometry);
        arrow = createWatershedArrowOverlay(currentGeometry);

        if (!scene.children.includes(overlay)) {
          scene.add(overlay);
        }
        if (!scene.children.includes(arrow)) {
          scene.add(arrow);
        }
      },

      updateFromUI: (next: WatershedConfig): void => {
        config.enabled = next.enabled;
        // When the tool is switched off, hide the highlight and forget the last
        // pour point so re-enabling recomputes from scratch.
        if (!next.enabled && overlay) {
          overlay.visible = false;
          if (arrow) {
            arrow.visible = false;
          }
          lastCell = -2;
          lastWatershedCell = -2;
        }
      },

      update: (): void => {
        if (!config.enabled || !overlay || !camera || !terrainMesh || !grid) {
          if (overlay) {
            overlay.visible = false;
          }
          if (arrow) {
            arrow.visible = false;
          }
          return;
        }

        // Nothing traced until the pointer moves over the terrain.
        if (!hasPointer) {
          return;
        }

        // Reuse the cached grid; rebuild the height array from live geometry so
        // painted/eroded edits are reflected.
        const position = terrainMesh.geometry.getAttribute(
          "position",
        ) as THREE.BufferAttribute;
        const array = position.array as Float32Array;
        for (let vertex = 0; vertex < heights.length; vertex++) {
          heights[vertex] = array[vertex * 3 + 2];
        }

        pointer.x = (lastPointerClientX / window.innerWidth) * 2 - 1;
        pointer.y = -(lastPointerClientY / window.innerHeight) * 2 + 1;
        raycaster.setFromCamera(pointer, camera);

        const [hit] = raycaster.intersectObject(terrainMesh);
        if (!hit) {
          overlay.visible = false;
          if (arrow) {
            arrow.visible = false;
          }
          lastCell = -2;
          return;
        }

        const cell = getCellIndexAtWorld(grid, hit.point.x, hit.point.z);

        // Re-trace the network whenever the heights differ from the ones it was
        // built from, and forget the parked cell so the hover stays in sync.
        if (
          network === null ||
          networkHeights === null ||
          !sameHeights(networkHeights, heights)
        ) {
          network = createDrainageNetwork(heights, grid.gridDim);
          networkHeights = Float32Array.from(heights);
          lastCell = -2;
        }

        // Skip recomputation while the cursor stays within the same terrain
        // cell: the disc of pour points is derived from that cell, so the
        // traced area cannot change either.
        if (cell === lastCell) {
          overlay.visible = true;
          if (arrow) {
            arrow.visible = true;
          }
          return;
        }

        // Trace the union of the catchments of every cell in the disc around
        // the cursor, which gives a wider basin than the one cell under it.
        const pourPoints = getCellIndicesInCircleAtWorld(
          grid,
          hit.point.x,
          hit.point.z,
          POUR_CIRCLE_RADIUS,
        );

        // traceWatershedDistanceFromPoints writes straight into the reused
        // working distance array (hop count from the nearest highlight
        // point, or -1 outside the watershed).
        traceWatershedDistanceFromPoints(
          network,
          grid.gridDim,
          pourPoints,
          distance,
        );

        // Fade the highlight with distance: full strength on the pour
        // points, dropping to the floor intensity `HIGHLIGHT_FADE_STEPS`
        // hops up the drainage network, so most of the catchment stays
        // visibly highlighted while the near-field dominates.
        for (let index = 0; index < intensity.length; index++) {
          const steps = distance[index];
          intensity[index] =
            steps < 0
              ? 0
              : Math.max(
                  HIGHLIGHT_FLOOR_INTENSITY,
                  1 - steps / HIGHLIGHT_FADE_STEPS,
                );
        }

        // Cache the watershed result so same-cell hovers skip the Three.js
        // buffer copy. The drainage network is already cached, so when the
        // cell hasn't changed the full mask copy is avoided entirely.
        if (cell !== lastWatershedCell) {
          setWatershedMask(overlay, intensity);
          if (arrow) {
            setWatershedArrows(arrow, grid, terrainMesh.geometry, intensity);
          }
          lastWatershedCell = cell;
        }

        lastCell = cell;
        overlay.visible = true;
        if (arrow) {
          arrow.visible = true;
        }
      },

      isHighlighting: (): boolean => overlay !== null && overlay.visible,
    };

    // Store the instance on the world so `getWatershedHighlightManager(world)`
    // returns this manager on later frames. Without this assignment the factory
    // builds a fresh manager every frame, and the switched-off path operates on
    // a manager whose overlay was never created, so the previous highlight
    // lingers in the scene after the tool is turned off.
    resources.watershedHighlightManager = manager;

    return manager;
  };
