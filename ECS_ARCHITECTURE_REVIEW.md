# ECS Architecture Review — demoviz5

_Reviewed files: `src/components/components.ts`, world/renderer/scene systems, factories, resource caches, `src/storage.ts`, and the unit tests._

## Overall

The ECS usage is idiomatic in the parts that matter most: SoA components with serializable types, tag components, `observe`/`onAdd`/`onRemove` init systems, and a clear `world`/`scene`/`renderer` system split. The `$` entity-ID suffix convention is followed consistently. There are no class definitions, so the no-classes rule is honored.

The main weaknesses are: (1) a chunk of mutable simulation state lives **outside** the ECS, (2) several systems do avoidable per-frame work, and (3) a few conventions from `AGENTS.md` are broken. Details below, ordered by impact.

---

## Remediation status

All twenty items were addressed in the checklist's phases 0–13, with a few
partial/deferred notes. Status per item:

| Item | Topic                                                  | Status                                                                                                                                                                                          |
| ---- | ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | Animal behaviour outside the ECS                       | Fixed — moved to an `AnimalBehaviour` component (Phase 3.1).                                                                                                                                    |
| 2    | Per-frame debug query/logging in `visualizationSystem` | Fixed (Phase 1.1).                                                                                                                                                                              |
| 3    | Per-entity resource caches never cleaned               | Fixed — removal observers + reset hook (Phase 4.1–4.3).                                                                                                                                         |
| 4    | `materialSystem` reassigns materials every frame       | Fixed — assign only on change (Phase 1.2).                                                                                                                                                      |
| 5    | Query hash rebuilt every frame                         | Fixed — `getQuery`/`registerQuery` cache (Phase 5.1).                                                                                                                                           |
| 6    | Shared singleton meshes toggled per entity             | Fixed — reference/ownership guard + `resolveEntityMesh` in `hidden` (Phase 6.1).                                                                                                                |
| 7    | Service-locator globals                                | Fixed for the ten named resources — they hang on the world (Phase 10.1). **Deferred:** the keyboard-camera controller is still a module singleton holding the world/controls it was built with. |
| 8    | Per-frame allocations in Three.js systems              | Fixed (Phase 2.1–2.2).                                                                                                                                                                          |
| 9    | `pickEntityAt` recursive raycast per entity            | Fixed — one raycast pass + reverse lookup (Phase 7.1).                                                                                                                                          |
| 10   | Heavy per-animal texture sampling                      | Partial — precomputed direction tables (Phase 13.4); the cached grass mask is deferred (no profiling evidence).                                                                                 |
| 11   | O(n) base64 conversion                                 | Fixed — chunked conversion in `src/utils/base64.ts` (Phase 8.1).                                                                                                                                |
| 12   | `simulationSystem` god-function                        | Fixed — split into `terrainGeometrySystem` / `uniformSyncSystem` / `cloudSystem` (Phase 11.1).                                                                                                  |
| 13   | `function` declarations remain                         | Fixed — arrow consts throughout (Phase 9.1).                                                                                                                                                    |
| 14   | `console.log`/`Date.now()` in a game-time system       | Fixed (Phase 1.3).                                                                                                                                                                              |
| 15   | `new Error("OH NO")`                                   | Fixed — graceful skip + `logger.warn` (Phase 1.1).                                                                                                                                              |
| 16   | `fpsSystem` module-level counters                      | Fixed — moved onto the world context (Phase 1.4).                                                                                                                                               |
| 17   | Redundant selection state                              | Fixed — `Selected` tag is the single source of truth (Phase 13.1).                                                                                                                              |
| 18   | String→enum casts                                      | Fixed — enum-typed component stores (Phase 12.1).                                                                                                                                               |
| 19   | `Name` on every entity for debug                       | Fixed — `Name` only on persistent labels; inspector derives a fallback (Phase 13.2).                                                                                                            |
| 20   | Fragile component filter in serialization              | Fixed — `Object.values(Components)` directly (Phase 13.3).                                                                                                                                      |

**Deferred / exceptions:**

- Item 7: the keyboard-camera controller remains a module-level singleton; it
  holds the world and OrbitControls it was created with, so a load that rebuilds
  the camera would need a dispose before it is recreated. The review scoped item
  7 to the ten named resources, so this was left for a separate change.
- Item 10: the coarser cached-grass-mask variant is deferred; `getMaterialAtPosition`
  is a CPU `Float32Array` lookup with no GPU readback, and no profiling shows it matters.
- `console.log` remains only in `src/utils/debugUtils.ts`, a deliberate, unused
  browser-console image renderer whose CSS-styled image output the pino `logger`
  cannot express. No `console.log` remains in any system or application module.

---

## High impact

### 1. Animal behaviour state lives outside the ECS

`src/scene/systems/animal.ts:25`

```ts
const animalBehaviourState = new Map<number, AnimalBehaviourState>();
```

This is parallel mutable state keyed by entity id, and it has real consequences:

- **Not serialized.** Save/load resets the world (`src/storage.ts:121`) but this `Map` survives, so recycled entity ids inherit the _previous_ occupant's wander angle and deposit cadence. A reloaded herd behaves as if it never left.
- **Not data-oriented.** It defeats the SoA locality the components README is built on.
- **Leaks.** Entities are never removed today, but `removeEntity` is a supported bitecs path and this `Map` would never be cleaned.

**Fix:** make it a component, e.g.

```ts
export const AnimalBehaviour = {
  wanderAngle: f32([]),
  secondsSinceDirectionChange: f32([]),
  secondsSinceDeposit: f32([]),
  depositIntervalSeconds: f32([]),
  depositWindowSeconds: f32([]),
};
```

That restores serialization, locality, and cleanup via `onRemove(AnimalBehaviour)`.

### 2. Per-frame debug query + logging in `visualizationSystem`

`src/scene/systems/visualization.ts:31-39`

```ts
const entities$ = query(world, []);
logger.info(`ENTITIES: ${entities$}`);
const [terrain$] = query(world, [Terrain]);
if (!terrain$) {
  throw new Error("OH NO");
}
logger.info(`Viz mode Name ${Name.value[terrain$]}`);
```

`query(world, [])` enumerates every entity **every frame**, stringifies the result into a log line every frame, and re-queries `Terrain` every frame. This is the single worst hot-path cost in the codebase (and noisy logs). The `throw new Error("OH NO")` also crashes a frame rather than degrading gracefully if terrain is missing.

**Fix:** delete the debug query/logging; resolve terrain once at init (or via `registerQuery`/`onAdd(Terrain)`) and return early with a `logger.warn` if absent.

### 3. Per-entity resource caches are never cleaned

`src/scene/resources/meshInstances.ts` (`entityInstances`), `src/scene/resources/viewpoint.ts` (`viewpointCameras`)

These hold non-serializable Three.js objects, which is the correct reason to keep them out of components — but nothing disposes or deletes entries on entity removal or `resetWorld`. After a load, an entity id can be recycled while the old `THREE.Mesh`/`THREE.PerspectiveCamera` is still cached; `createMeshInstance` overwrites the entry without disposing the old mesh (leak), and `resolveEntityMesh` can hand back a stale object.

**Fix:** register cleanup observers (`observe(world, onRemove(MeshRef, Renderable), ...)` → `disposeMeshInstance`, `onRemove(Viewpoint)` → `removeViewpointCamera`) and add a reset hook used by `storage.ts`.

### 4. `materialSystem` reassigns materials every frame

`src/scene/systems/material.ts`

```ts
for (const mesh$ of materialMeshes$) {
  // ...
  mesh.material = getMaterial(materialId as MaterialEnum);
}
```

The assignment runs unconditionally for every `[MeshRef, MaterialRef]` entity every frame, even when `MaterialRef.ref` is unchanged. Assigning a Three.js material triggers internal checks and can force shader recompiles. Only write when the ref actually changed.

**Fix:** compare against `mesh.material` (as the log already does) and only assign on change, or use `onSet(MaterialRef)` to react to changes.

---

## Medium impact

### 5. Query calls rebuild a hash every frame

bitecs 0.4's `query` is memoized internally (`queriesHashMap`), but each call still rebuilds the query hash string (component ids sorted + joined). `positionSystem`, `materialSystem`, `animalSystem`, `visualizationSystem`, and `selection` call `query()` fresh each frame.

**Fix:** `registerQuery(world, terms)` once at module scope and iterate the cached `Query.dense` (or use `queryCheckEntity` for single-entity checks). Given the small entity count (~14), the payoff is modest, but it's the bitecs-recommended pattern and removes the string building from hot paths.

### 6. Shared singleton meshes are added/removed/toggled per entity

`src/scene/systems/init/renderable.ts`, `src/scene/systems/init/hidden.ts`

`onRemove(MeshRef, Renderable)` calls `scene.remove(getMesh(meshId))` for shared cached meshes, and `hidden.ts` sets `mesh.visible` on the shared mesh. If two entities reference the same shared mesh, removing or hiding one affects the other. Today only one entity references each shared mesh, so it's latent — but it's fragile.

Also inconsistent: `renderable.ts` respects `hasMeshInstanceFactory`, while `hidden.ts` always calls `getMesh`, so a `Hidden` animal instance can't be hidden individually.

**Fix:** reference-count shared resources, or route `hidden.ts` through `resolveEntityMesh` like `renderable.ts` does.

### 7. Service-locator globals instead of injected resources

`_renderer`, `waterSimulation`, `controls`, `serializer`, `globalGameClock`, `organicMatterDepositor`, `surfaceMaterialTexture`, `_terrainStateManager`, `_terrainPaintingManager`, `_watershedHighlightManager`.

Systems reach these through module-level getters, so correctness depends on init order and tests must call setters (`setSurfaceMaterialTexture`, `setOrganicMatterDepositor`) before a system works — visible throughout `tests/unit/animal.test.ts`. This is the biggest testability/order-coupling cost.

**Fix (pragmatic):** hang resources on the world context object (`createWorld(context)` already merges it), or pass a `resources` argument to systems. You don't need a DI framework — an explicit `{ scene, renderer, simulation, terrainPainting }` object threaded through the system signatures would remove most globals.

### 8. Per-frame allocations in Three.js systems

- `src/scene/systems/sunBackground.ts`: allocates `daySkyColor`, `nightSkyColor`, and a new `THREE.Color()` every frame, and scans `scene.children` to find the ambient light every frame. Hoist the color constants and cache the ambient-light reference.
- `src/scene/systems/starfield.ts`: allocates a `new THREE.Vector3` and recomputes the constant orbit axis every frame. Hoist both to module scope.

### 9. `pickEntityAt` does a recursive raycast per entity

`src/renderer/systems/init/selection.ts:58`

For every right-click it loops all `Renderable` entities and calls `raycaster.intersectObject(object, true)` recursively. Raycasting the scene once (`raycaster.intersectObjects(scene.children, true)`) and mapping the hit object back to an entity (a reverse cache) is cheaper and simpler.

### 10. `animalSystem` does heavy per-animal texture sampling

`src/scene/systems/animal.ts` reads `getMaterialAtPosition` up to 8×4 = 32+ times per animal per frame, plus repeated trig. At ~4 animals this is fine, but it's the kind of loop that scales poorly. A cached grass mask sampled at a coarser stride, or precomputed direction tables, would cut it substantially.

### 11. `storage.ts` base64 conversion is O(n) string concatenation

`arrayBufferToBase64` builds a binary string char-by-char (`binary += String.fromCharCode(bytes[i])`) before `btoa`. For a multi-MB GPU/terrain snapshot this is slow and allocation-heavy. Use a chunked conversion or `FileReader.readAsDataURL`/`Blob`.

### 12. `simulationSystem` is a ~250-line god-function

`src/renderer/systems/simulation.ts` mixes uniform sync, cloud spheres, terrain-geometry rebuild, wind tracking, and material binding. Split into focused systems (`uniformSyncSystem`, `cloudSystem`, `terrainGeometrySystem`) so each has one reason to run and ordering is explicit.

---

## Low impact / conventions

### 13. `AGENTS.md` says arrow functions only — several `function` declarations remain

- `src/world/factories/animal.ts:23` `createAnimal`
- `src/world/factories/terrain.ts:14` `createTerrain`
- `src/world/factories/sunSphere.ts:7` `createSunSphere`
- `src/world/factories/sunLight.ts:7` `createSunLight`
- `src/scene/systems/visualization.ts:98` `getCurrentMaterial`
- `src/ui/ui.tsx:15,20` `initGameUI` / `renderGameUI`
- `src/nodes/material/debug/*.ts` factories

Convert to `const x = (...) => ...`. Note `getCurrentMaterial` is also defined _after_ its use (function hoisting) — as an arrow const it should move above `visualizationSystem` or into its own module.

### 14. `console.log` and wall-clock `Date.now()` in a game-time system

`src/scene/systems/animal.ts:324`. The system's own comments stress that behaviour advances on game time, never wall clock — yet the debug line keys off `Date.now()`. Use `logger` and `world.gameTime`.

### 15. `new Error("OH NO")` — replace with a typed/descriptive message or a graceful skip (see item 2).

### 16. `fpsSystem` uses module-level mutable counters

`src/world/systems/fps.ts:3-4` `frameCount`/`fpsUpdateTime`. These are global state that would be better as world-context fields (or a component) so they survive/reset predictably.

### 17. Redundant selection state

`world.selectedEntity$` duplicates the `Selected` tag. The tag is the source of truth in queries; the context field is a convenience for React. Consider deriving the id from `query(world, [Selected])` or keeping the context field as the single source and dropping the tag. (The stale-id guards via `hasComponent` are good — keep those.)

### 18. String→enum casts hide type mismatches

`MeshRef.ref`, `MaterialRef.ref`, `ObjectRef.ref` are `str([])` (so `string`), then cast with `as MeshEnum` / `as MaterialEnum` / `as ResourceEnum` throughout `positionSystem`, `materialSystem`, `selection`, etc. Consider typing the component fields as the enum union (or numeric `ref` ids) so the cast is unnecessary.

### 19. `Name` on every entity purely for debug/inspector

Fine at this scale, but it inflates every entity's serialized footprint. A debug-only component added lazily by the inspector would be leaner.

### 20. Fragile component filter in serialization

`src/storage.ts:33` `Object.values(Components).filter(v => !(v instanceof Function))`. The components module exports only component objects; `instanceof Function` is unnecessary and fragile (e.g. if a helper is ever added).

---

## Suggested order

1. Move animal behaviour into an `AnimalBehaviour` component (fixes a real save/load bug).
2. Strip the per-frame debug query/logging from `visualizationSystem` and fix the material assignment in `materialSystem` (immediate perf wins).
3. Add cleanup observers + a reset hook for `meshInstances`/`viewpointCameras`.
4. Cache queries with `registerQuery`.
5. Thread resources explicitly instead of globals; then split `simulationSystem`.
6. Convention sweep: arrow functions, logger over `console.log`, hoist per-frame allocations.

The project's `components/README.md` and `world/README.md` are genuinely good guidance — items 1 and 3 are exactly the cases where the code drifted from its own documented rules.
