import * as THREE from "three";

import { getMesh, type MeshEnum } from "@/scene/resources/mesh";

/**
 * A factory that produces a fresh mesh for a single entity.
 *
 * Used for mesh types where each entity needs its own object (e.g. animals),
 * as opposed to shared singleton meshes (e.g. terrain) that are reused across
 * entities through the object cache.
 */
export type MeshInstanceFactory = () => THREE.Mesh;

// Mesh types that require one mesh instance per entity, mapped to their factory.
const instanceFactories = new Map<MeshEnum, MeshInstanceFactory>();

// Live per-entity mesh instances, keyed by entity id.
const entityInstances = new Map<number, THREE.Mesh>();

/**
 * Register a factory for a mesh type that requires a per-entity instance.
 *
 * Call this during scene init (see `initMeshes`) for every mesh type that can
 * be referenced by multiple entities.
 */
export const registerMeshInstanceFactory = (
  meshId: MeshEnum,
  factory: MeshInstanceFactory,
): void => {
  instanceFactories.set(meshId, factory);
};

/**
 * Whether a given mesh type requires a per-entity instance.
 */
export const hasMeshInstanceFactory = (meshId: MeshEnum): boolean =>
  instanceFactories.has(meshId);

/**
 * Create a fresh mesh instance for an entity and track it for later lookup and
 * disposal.
 */
export const createMeshInstance = (
  entity$: number,
  meshId: MeshEnum,
): THREE.Mesh => {
  const factory = instanceFactories.get(meshId);
  if (!factory) {
    throw new Error(`No instance factory registered for mesh ${meshId}`);
  }
  // A recycled entity id can still own a previous instance; dispose it before
  // overwriting so the old mesh does not leak.
  disposeMeshInstance(entity$);
  const instance = factory();
  entityInstances.set(entity$, instance);
  return instance;
};

/**
 * Get the per-entity instance for an entity, if one has been created.
 */
export const getMeshInstance = (entity$: number): THREE.Mesh | undefined =>
  entityInstances.get(entity$);

/**
 * Resolve the mesh to use for an entity.
 *
 * Returns the entity's own instance when the mesh type requires per-entity
 * instances, otherwise the shared cached mesh. Returns `undefined` when an
 * instance was expected but has not been created yet.
 */
export const resolveEntityMesh = (
  entity$: number,
  meshId: MeshEnum,
): THREE.Mesh | undefined => {
  if (hasMeshInstanceFactory(meshId)) {
    return getMeshInstance(entity$);
  }
  return getMesh(meshId);
};

/**
 * Dispose a mesh instance's geometry and material.
 */
const disposeInstanceMesh = (instance: THREE.Mesh): void => {
  instance.geometry.dispose();
  if (Array.isArray(instance.material)) {
    instance.material.forEach((material) => material.dispose());
  } else {
    instance.material.dispose();
  }
};

/**
 * Dispose and forget a per-entity instance.
 */
export const disposeMeshInstance = (entity$: number): void => {
  const instance = entityInstances.get(entity$);
  if (!instance) {
    return;
  }
  entityInstances.delete(entity$);
  disposeInstanceMesh(instance);
};

/**
 * Remove every live per-entity instance from the scene and dispose it.
 *
 * Used when the world is reset on load: the pre-load meshes would otherwise
 * stay in the scene, since `resetWorld` clears the entity table without
 * running the `onRemove` observers that normally detach them.
 */
export const disposeAllMeshInstances = (scene: THREE.Scene): void => {
  for (const instance of entityInstances.values()) {
    scene.remove(instance);
    disposeInstanceMesh(instance);
  }
  entityInstances.clear();
};

/**
 * Reset all registered factories and live instances. Intended for tests.
 */
export const resetMeshInstances = (): void => {
  instanceFactories.clear();
  entityInstances.clear();
};
