import {
  addComponent,
  hasComponent,
  removeComponent,
  type World,
} from "bitecs";
import * as THREE from "three";

import type { RendererInitSystem } from "@/renderer/types";

import {
  MeshRef,
  ObjectRef,
  Renderable,
  Selected,
} from "@/components/components";
import { resolveEntityMesh } from "@/scene/resources/meshInstances";
import { GeneralObjectEnum } from "@/scene/resources/object";
import { getObject } from "@/scene/resources/objectCache";
import { getQuery } from "@/utils/queryCache";

const RENDERABLE_TERMS = [Renderable];
const SELECTED_TERMS = [Selected];

/**
 * Resolve the Three.js object that represents an entity, so it can be
 * raycast against.
 *
 * Entities are addressed either by `ObjectRef` (a cached object such as the
 * camera or sun light) or by `MeshRef` (a mesh from the cache, or a
 * per-entity instance for types like `Animal`). Returns `undefined` when the
 * entity has neither reference, or when the referenced resource is missing.
 */
const resolveEntityObject = (
  world: World,
  entity$: number,
): THREE.Object3D | undefined => {
  if (hasComponent(world, entity$, ObjectRef)) {
    return getObject(ObjectRef.ref[entity$]);
  }

  if (hasComponent(world, entity$, MeshRef)) {
    return resolveEntityMesh(entity$, MeshRef.ref[entity$]);
  }

  return undefined;
};

/**
 * Find which renderable entity sits under a normalized-device-coordinate
 * point, or -1 when the pointer is over nothing renderable.
 *
 * Resolves every renderable entity's object once, raycasts them in a single
 * pass (hits come back nearest-first), then walks each hit up to the entity
 * that owns it. Hidden objects are skipped, so an animal standing on the
 * terrain is picked instead of the terrain behind it. Only entity objects are
 * raycast, not every scene child, so unmanaged scene objects are ignored.
 */
export const pickEntityAt = (world: World, ndc: THREE.Vector2): number => {
  const camera = getObject(GeneralObjectEnum.Camera) as THREE.Camera;
  const raycaster = new THREE.Raycaster();
  raycaster.setFromCamera(ndc, camera);

  const candidates: THREE.Object3D[] = [];
  const entityByObject = new Map<THREE.Object3D, number>();
  for (const entity$ of getQuery(world, RENDERABLE_TERMS).dense) {
    const object = resolveEntityObject(world, entity$);
    if (object === undefined || !object.visible) {
      continue;
    }
    candidates.push(object);
    entityByObject.set(object, entity$);
  }

  for (const hit of raycaster.intersectObjects(candidates, true)) {
    // A hit can land on a child mesh, so walk up to the owning entity.
    for (
      let node: THREE.Object3D | null = hit.object;
      node;
      node = node.parent
    ) {
      const entity$ = entityByObject.get(node);
      if (entity$ !== undefined) {
        return entity$;
      }
    }
  }

  return -1;
};

/**
 * Register right-click-to-select on the render canvas.
 *
 * Right-clicking a renderable entity tags it with `Selected` (clearing any
 * previous selection, since only one entity is selected at a time). The tag is
 * the single source of truth; the properties pane reads the id back off it.
 * Right-clicking empty space clears the selection.
 */
export const selectionInitSystem: RendererInitSystem = (
  world,
  _scene,
  renderer,
) => {
  const canvas: HTMLElement = renderer.domElement;

  canvas.addEventListener("contextmenu", (event: MouseEvent) => {
    event.preventDefault();

    const ndc = new THREE.Vector2(
      (event.clientX / window.innerWidth) * 2 - 1,
      -(event.clientY / window.innerHeight) * 2 + 1,
    );

    const hitEntity$ = pickEntityAt(world, ndc);

    // Clear any previous selection so exactly one entity carries `Selected`.
    for (const entity$ of getQuery(world, SELECTED_TERMS).dense) {
      if (entity$ !== hitEntity$) {
        removeComponent(world, entity$, Selected);
      }
    }

    if (hitEntity$ === -1) {
      return;
    }

    addComponent(world, hitEntity$, Selected);
  });
};
