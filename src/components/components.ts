import { f32, str } from "bitecs/serialization";

import type { GeneralObjectEnum } from "@/scene/resources/object";
import type { MaterialEnum } from "@/scene/resources/material";
import type { MeshEnum } from "@/scene/resources/mesh";

/** Tag components */
export const Camera = {};
export const Terrain = {};
export const Animal = {};

/**
 * Tag component: this entity is a first-person viewpoint - a place to stand
 * and look at the scene from. Its world position comes from `Position` and
 * the direction it faces from `Orientation` (a world-space quaternion); the
 * matching first-person camera lives in the per-entity cache in
 * `scene/resources/viewpoint.ts`.
 */
export const Viewpoint = {};

export const Renderable = {};
export const Hidden = {};

/** Tag component: this entity was right-clicked and is shown in the inspector pane. */
export const Selected = {};

export const Name = {
  value: str([]),
};

export const Position = {
  x: f32([]),
  y: f32([]),
  z: f32([]),
};

export const Velocity = {
  x: f32([]),
  y: f32([]),
  z: f32([]),
};

/**
 * Per-animal behaviour state, advanced on game time by the animal system.
 *
 * Kept as a component rather than module state so it serializes with the
 * world: a loaded herd resumes each animal's wander and deposit cadence
 * instead of inheriting whatever a recycled entity id last held.
 */
export const AnimalBehaviour = {
  /** Current heading of the random walk, in radians. */
  wanderAngle: f32([]),
  /** Game seconds since the heading was last redrawn. */
  secondsSinceDirectionChange: f32([]),
  /** Game seconds since the last organic-matter pat came due. */
  secondsSinceDeposit: f32([]),
  /** Game seconds until the next pat comes due. */
  depositIntervalSeconds: f32([]),
  /** Seconds still to run in the pat being dropped right now (0 = not dropping). */
  depositWindowSeconds: f32([]),
};

/**
 * World-space orientation stored as a quaternion (x, y, z, w).
 *
 * Used by first-person `Viewpoint` entities to record the direction the
 * viewer faces. The stored quaternion is applied directly to the entity's
 * camera, so a viewpoint always renders exactly as it was placed even if the
 * terrain under it changes shape.
 */
export const Orientation = {
  x: f32([]),
  y: f32([]),
  z: f32([]),
  w: f32([]),
};

// The `str` stores hold strings, but the values are always enum members, so
// the fields are typed as those unions. That makes the casts at the call sites
// (getMesh/getMaterial/getObject/resolveEntityMesh) unnecessary.
export const MeshRef = {
  ref: str([]) as MeshEnum[],
};

export const MaterialRef = {
  ref: str([]) as MaterialEnum[],
};

export const ObjectRef = {
  ref: str([]) as GeneralObjectEnum[],
};
