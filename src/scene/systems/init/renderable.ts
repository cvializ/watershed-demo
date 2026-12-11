import {
  getAllEntities,
  hasComponent,
  observe,
  onAdd,
  onRemove,
  type World,
} from "bitecs";
import * as THREE from "three";

import type { SceneInitSystem } from "@/scene/types";

import { MeshRef, ObjectRef, Renderable } from "@/components/components";
import { getMesh, MeshEnum } from "@/scene/resources/mesh";
import {
  createMeshInstance,
  disposeMeshInstance,
  getMeshInstance,
  hasMeshInstanceFactory,
} from "@/scene/resources/meshInstances";
import { getObject } from "@/scene/resources/objectCache";
import { logger } from "@/utils/logger";

/**
 * Whether another renderable entity still references the same shared mesh.
 *
 * Shared cached meshes are added to the scene once per referencing entity, so
 * detaching on the first removal would take the mesh away from the entities
 * still using it. This reads world state rather than module-level bookkeeping,
 * so a `resetWorld` cannot leave a stale reference count behind.
 */
const otherRenderableUsesMesh = (
  world: World,
  meshId: MeshEnum,
  removedEntity$: number,
): boolean => {
  for (const entity$ of getAllEntities(world)) {
    if (entity$ === removedEntity$) {
      continue;
    }
    if (
      hasComponent(world, entity$, MeshRef) &&
      hasComponent(world, entity$, Renderable) &&
      MeshRef.ref[entity$] === meshId
    ) {
      return true;
    }
  }
  return false;
};

/**
 * Detach the mesh a renderable entity owns from the scene.
 *
 * Shared cached meshes stay in the scene while another entity still references
 * them; only the last owner detaches. Per-entity instances are removed and
 * disposed individually.
 *
 * Shared between the `onRemove` observer and the load path, which has to
 * detach the pre-load entities before `resetWorld` clears the entity table.
 */
export const detachMeshRef = (
  world: World,
  scene: THREE.Scene,
  entity$: number,
): void => {
  const meshId = MeshRef.ref[entity$];
  if (hasMeshInstanceFactory(meshId)) {
    const instance = getMeshInstance(entity$);
    if (instance) {
      scene.remove(instance);
      disposeMeshInstance(entity$);
    }
    return;
  }
  if (!otherRenderableUsesMesh(world, meshId, entity$)) {
    scene.remove(getMesh(meshId));
  }
};

/**
 * Detach the cached object a renderable entity owns from the scene. Shared
 * between the `onRemove` observer and the load path.
 */
export const detachObjectRef = (
  scene: THREE.Scene,
  entity$: number,
): void => {
  const objectRef = ObjectRef.ref[entity$];
  if (objectRef) {
    scene.remove(getObject(objectRef));
  }
};

export const initRenderables: SceneInitSystem = (world, scene): void => {
  logger.info("[renderable:init]");

  // Handle MeshRef + Renderable entities
  observe(world, onAdd(MeshRef, Renderable), (entity$) => {
    logger.debug("RENDERABLE ADDED");
    const meshId = MeshRef.ref[entity$];
    if (hasMeshInstanceFactory(meshId)) {
      // Mesh types that need one object per entity get a fresh instance
      scene.add(createMeshInstance(entity$, meshId));
      return;
    }
    scene.add(getMesh(meshId));
  });

  observe(world, onRemove(MeshRef, Renderable), (eid$) => {
    logger.debug("RENDERABLE REMOVED");
    logger.debug(`Remove mesh ${MeshRef.ref[eid$]}`);
    detachMeshRef(world, scene, eid$);
  });

  // Handle ObjectRef + Renderable entities
  observe(world, onAdd(ObjectRef, Renderable), (entity$) => {
    logger.debug("OBJECTREF RENDERABLE ADDED");
    const objectRef = ObjectRef.ref[entity$];
    if (objectRef) {
      scene.add(getObject(objectRef));
    }
  });

  observe(world, onRemove(ObjectRef, Renderable), (eid$) => {
    logger.debug("OBJECTREF RENDERABLE REMOVED");
    logger.debug(`Remove object ${ObjectRef.ref[eid$]}`);
    detachObjectRef(scene, eid$);
  });
};
