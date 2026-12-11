import { test, expect } from "@playwright/test";
import { createWorld, hasComponent } from "bitecs";
import { Position } from "src/components/components";
import { createGameWorldContext } from "src/context";
import { MeshEnum } from "src/scene/resources/mesh";
import {
  createStarfieldResource,
  getStarfieldResource,
} from "src/scene/resources/meshes/starfield";
import { getObject, setObject } from "src/scene/resources/objectCache";
import { starfieldSystem } from "src/scene/systems/starfield";
import { computeStarfieldOpacity } from "src/scene/systems/starfield";
import { createStarfield } from "src/world/factories/starfield";
import * as THREE from "three";

test.describe("computeStarfieldOpacity", () => {
  test("returns 0 when the sun is well above the horizon (sunHeight = 10)", () => {
    const opacity = computeStarfieldOpacity(10);
    expect(opacity).toBe(0);
  });

  test("returns 0 when the sun is exactly at the fade threshold (sunHeight = 5)", () => {
    const opacity = computeStarfieldOpacity(5);
    expect(opacity).toBe(0);
  });

  test("returns 1 when the sun is at the horizon (sunHeight = 0)", () => {
    const opacity = computeStarfieldOpacity(0);
    expect(opacity).toBe(1);
  });

  test("returns 1 when the sun is below the horizon (sunHeight = -10)", () => {
    const opacity = computeStarfieldOpacity(-10);
    expect(opacity).toBe(1);
  });

  test("returns 0.5 when the sun is halfway to the horizon (sunHeight = 2.5)", () => {
    const opacity = computeStarfieldOpacity(2.5);
    expect(opacity).toBe(0.5);
  });
});

test.describe("createStarfieldResource", () => {
  test("returns a THREE.Group with star points and streak lines", () => {
    const resource = createStarfieldResource();
    expect(resource).toBeInstanceOf(THREE.Group);
    expect(resource.children.length).toBe(2);
    expect(resource.children[0]).toBeInstanceOf(THREE.Points);
    expect(resource.children[1]).toBeInstanceOf(THREE.LineSegments);
  });

  test("creates a point cloud with 20000 vertices", () => {
    const resource = createStarfieldResource();
    const starPoints = resource.children[0] as THREE.Points<
      THREE.BufferGeometry,
      THREE.PointsMaterial
    >;
    const geometry = starPoints.geometry as THREE.BufferGeometry;
    const positions = geometry.getAttribute("position");
    expect(positions.count).toBe(20000);
  });

  test("positions stars on a sphere of radius 75", () => {
    const resource = createStarfieldResource();
    const starPoints = resource.children[0] as THREE.Points<
      THREE.BufferGeometry,
      THREE.PointsMaterial
    >;
    const geometry = starPoints.geometry as THREE.BufferGeometry;
    const positions = geometry.getAttribute("position");
    let worstRadiusError = 0;
    for (let index = 0; index < positions.count; index++) {
      const x = positions.getX(index);
      const y = positions.getY(index);
      const z = positions.getZ(index);
      const distance = Math.sqrt(x * x + y * y + z * z);
      worstRadiusError = Math.max(worstRadiusError, Math.abs(distance - 75));
    }
    // `toBeCloseTo(75, 0)` tolerates 0.5; assert the worst radius error once
    // rather than calling expect() for all 20000 stars.
    expect(worstRadiusError).toBeLessThan(0.5);
  });

  test("creates streak lines with 20000 segments", () => {
    const resource = createStarfieldResource();
    const streakLines = resource.children[1] as THREE.LineSegments<
      THREE.BufferGeometry,
      THREE.LineBasicMaterial
    >;
    const geometry = streakLines.geometry as THREE.BufferGeometry;
    const positions = geometry.getAttribute("position");
    // 20000 stars × 2 vertices per segment = 40000 vertices
    expect(positions.count).toBe(40000);
  });
});

test.describe("starfieldSystem", () => {
  test("sets the starfield opacity based on sun height", () => {
    const context = createGameWorldContext();
    context.sunPosition = { x: 0, y: 0, z: 0 }; // Sun at horizon — full opacity
    const world = createWorld(context);
    setObject(MeshEnum.Starfield, createStarfieldResource());
    createStarfield(world);
    starfieldSystem(world, undefined as unknown as THREE.Scene, 0);
    const resource = getStarfieldResource();
    const starPoints = resource.children[0] as THREE.Points<
      THREE.BufferGeometry,
      THREE.PointsMaterial
    >;
    expect((starPoints.material as THREE.PointsMaterial).opacity).toBe(1);
  });

  test("sets starfield opacity to 0 when sun is above the horizon", () => {
    const context = createGameWorldContext();
    context.sunPosition = { x: 0, y: 10, z: 0 }; // Sun well above horizon — no stars
    const world = createWorld(context);
    setObject(MeshEnum.Starfield, createStarfieldResource());
    createStarfield(world);
    starfieldSystem(world, undefined as unknown as THREE.Scene, 0);
    const resource = getStarfieldResource();
    const starPoints = resource.children[0] as THREE.Points<
      THREE.BufferGeometry,
      THREE.PointsMaterial
    >;
    expect((starPoints.material as THREE.PointsMaterial).opacity).toBe(0);
  });

  test("interpolates opacity linearly when sun is between horizon and fade threshold", () => {
    const context = createGameWorldContext();
    context.sunPosition = { x: 0, y: 2.5, z: 0 }; // Halfway between horizon and fade threshold
    const world = createWorld(context);
    setObject(MeshEnum.Starfield, createStarfieldResource());
    createStarfield(world);
    starfieldSystem(world, undefined as unknown as THREE.Scene, 0);
    const resource = getStarfieldResource();
    const starPoints = resource.children[0] as THREE.Points<
      THREE.BufferGeometry,
      THREE.PointsMaterial
    >;
    expect((starPoints.material as THREE.PointsMaterial).opacity).toBe(0.5);
  });

  test("does not create a Position component (fixed sphere, not world-space object)", () => {
    const context = createGameWorldContext();
    const world = createWorld(context);
    setObject(MeshEnum.Starfield, createStarfieldResource());
    const starfieldEntity$ = createStarfield(world);
    // Starfield should NOT carry a Position component (it's a fixed sphere, not
    // a world-space object). Membership is checked, not the raw buffer: the
    // component's typed arrays are process-global, so a stale write from an
    // earlier test's world could sit at the same entity index.
    expect(hasComponent(world, starfieldEntity$, Position)).toBe(false);
  });

  test("registers the starfield resource in the object cache", () => {
    const context = createGameWorldContext();
    const world = createWorld(context);
    setObject(MeshEnum.Starfield, createStarfieldResource());
    createStarfield(world);
    const cached = getObject(MeshEnum.Starfield);
    expect(cached).toBeDefined();
  });
});
