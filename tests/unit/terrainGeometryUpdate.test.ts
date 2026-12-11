import { expect, test } from "@playwright/test";
import { createTerrainHeightEditor } from "src/gpu/waterFlowSimulation/variables/createTerrainHeightEditing";
import { MeshEnum, setMesh } from "src/scene/resources/mesh";
import { createTerrainWireframeOverlayMesh } from "src/scene/resources/meshes/terrainWireframeOverlay";
import {
  resetTerrainGeometryUpdateState,
  TERRAIN_REBUILD_INTERVAL_FRAMES,
  updateTerrainGeometryFromRenderTarget,
} from "src/scene/systems/updateTerrainGeometry";
import * as THREE from "three";

// Matches the module's private height-map resolution.
const HEIGHT_MAP_SIZE = 512;
const TERRAIN_SIZE = 40;
const SEGMENTS = 4;
const TEXEL_COUNT = HEIGHT_MAP_SIZE * HEIGHT_MAP_SIZE;

type ReaderCall = { buffer: Float32Array };

/** Fake renderer readback: copies a fixture into the buffer it is handed. */
const makeReader = (fixture: Float32Array) => {
  const calls: ReaderCall[] = [];
  const reader = {
    readRenderTargetPixels: (
      _renderTarget: THREE.WebGLRenderTarget,
      _x: number,
      _y: number,
      _width: number,
      _height: number,
      buffer: Float32Array,
    ): void => {
      calls.push({ buffer });
      buffer.set(fixture);
    },
  };
  return { reader, calls };
};

const makeFixture = (): Float32Array => new Float32Array(TEXEL_COUNT * 4);

const setTexel = (
  fixture: Float32Array,
  texX: number,
  texY: number,
  value: number,
): void => {
  fixture[(texY * HEIGHT_MAP_SIZE + texX) * 4] = value;
};

/** Register a small square-grid terrain (with the overlay the update requires). */
const setupGeometry = () => {
  const geometry = new THREE.PlaneGeometry(
    TERRAIN_SIZE,
    TERRAIN_SIZE,
    SEGMENTS,
    SEGMENTS,
  );
  setMesh(MeshEnum.Terrain, new THREE.Mesh(geometry));
  setMesh(
    MeshEnum.TerrainWireframeOverlay,
    createTerrainWireframeOverlayMesh(geometry),
  );
  return geometry;
};

const renderTarget = new THREE.WebGLRenderTarget(1, 1);

test.describe("updateTerrainGeometryFromRenderTarget", () => {
  test.beforeEach(() => {
    resetTerrainGeometryUpdateState();
  });

  test("reuses one readback buffer across rebuilds", () => {
    const fixture = makeFixture();
    const { reader, calls } = makeReader(fixture);
    setupGeometry();

    for (let frame = 0; frame < TERRAIN_REBUILD_INTERVAL_FRAMES * 2; frame++) {
      updateTerrainGeometryFromRenderTarget(renderTarget, reader);
    }

    expect(calls.length).toBe(2);
    expect(calls[0].buffer).toBe(calls[1].buffer);
  });

  test("rebuilds at most once per cadence interval", () => {
    const fixture = makeFixture();
    const { reader, calls } = makeReader(fixture);
    setupGeometry();

    for (let frame = 0; frame < TERRAIN_REBUILD_INTERVAL_FRAMES - 1; frame++) {
      expect(updateTerrainGeometryFromRenderTarget(renderTarget, reader)).toBe(
        false,
      );
    }
    expect(calls.length).toBe(0);

    expect(updateTerrainGeometryFromRenderTarget(renderTarget, reader)).toBe(
      true,
    );
    expect(calls.length).toBe(1);

    for (let frame = 0; frame < TERRAIN_REBUILD_INTERVAL_FRAMES - 1; frame++) {
      expect(updateTerrainGeometryFromRenderTarget(renderTarget, reader)).toBe(
        false,
      );
    }
    expect(calls.length).toBe(1);
  });

  test("skips the normal recompute when the sampled heights are unchanged", () => {
    const fixture = makeFixture();
    const { reader } = makeReader(fixture);
    const geometry = setupGeometry();

    let normalRecomputes = 0;
    const originalComputeNormals = geometry.computeVertexNormals.bind(geometry);
    geometry.computeVertexNormals = () => {
      normalRecomputes++;
      return originalComputeNormals();
    };

    // First rebuild writes every vertex (nothing applied yet) and recomputes.
    for (let frame = 0; frame < TERRAIN_REBUILD_INTERVAL_FRAMES; frame++) {
      updateTerrainGeometryFromRenderTarget(renderTarget, reader);
    }
    expect(normalRecomputes).toBe(1);

    // Same heights on the second rebuild: normals stay untouched.
    for (let frame = 0; frame < TERRAIN_REBUILD_INTERVAL_FRAMES; frame++) {
      updateTerrainGeometryFromRenderTarget(renderTarget, reader);
    }
    expect(normalRecomputes).toBe(1);

    // A changed height field does recompute normals.
    setTexel(fixture, HEIGHT_MAP_SIZE / 2, HEIGHT_MAP_SIZE / 2, 3);
    for (let frame = 0; frame < TERRAIN_REBUILD_INTERVAL_FRAMES; frame++) {
      updateTerrainGeometryFromRenderTarget(renderTarget, reader);
    }
    expect(normalRecomputes).toBe(2);
  });

  test("applies the user-painted height edit on top of the sampled height", () => {
    const fixture = makeFixture();
    setTexel(fixture, HEIGHT_MAP_SIZE / 2, HEIGHT_MAP_SIZE / 2, 2);
    const { reader } = makeReader(fixture);
    const geometry = setupGeometry();

    const editor = createTerrainHeightEditor(HEIGHT_MAP_SIZE, TERRAIN_SIZE, 10);
    editor.paint(20, 20, 5, 3);

    for (let frame = 0; frame < TERRAIN_REBUILD_INTERVAL_FRAMES; frame++) {
      updateTerrainGeometryFromRenderTarget(renderTarget, reader, editor);
    }

    const positions = geometry.attributes.position;
    // Vertex (2, 2) is the plane centre: local (0, 0) → terrain (20, 20), whose
    // UV (0.5, 0.5) samples texel (256, 256) - the painted centre.
    const centreIndex = 2 * (SEGMENTS + 1) + 2;
    expect(positions.getZ(centreIndex)).toBeCloseTo(2 + 5, 3);
  });
});
