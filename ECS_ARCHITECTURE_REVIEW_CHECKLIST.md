# ECS Architecture Review — Implementation Checklist

Companion to `ECS_ARCHITECTURE_REVIEW.md`. Work top to bottom; each task is a
small, independently verifiable change set. Do not batch unrelated tasks.

## How to use this checklist

- `[ ]` = not started, `[~]` = in progress, `[x]` = done and validated.
- One task per change set. Keep diffs focused (see `AGENTS.md`).
- After every task that changes code: run `npm run validate` (lint + typecheck + build).
  Do not mark a task `[x]` until it passes.
- Tasks that touch behavior should add/adjust a unit test under `tests/unit/`.
- Re-read `ECS_ARCHITECTURE_REVIEW.md` for the rationale and file references behind each task.
- Project constraints that apply throughout: no classes, arrow functions only,
  absolute imports from `src/`, no barrel files, no `any`/`unknown`, no `console.log`
  (use `src/utils/logger.ts`).

## Progress legend

| Phase | Scope                           | Status |
| ----- | ------------------------------- | ------ |
| 0     | Baseline                        | `[x]`  |
| 1     | Hot-path quick wins             | `[x]`  |
| 2     | Per-frame allocations           | `[x]`  |
| 3     | Move animal state into ECS      | `[x]`  |
| 4     | Resource cache lifecycle        | `[x]`  |
| 5     | Query caching                   | `[x]`  |
| 6     | Shared-mesh observers           | `[x]`  |
| 7     | Selection raycast               | `[x]`  |
| 8     | Save/load performance           | `[x]`  |
| 9     | Arrow-function convention sweep | `[x]`  |
| 10    | Explicit resource injection     | `[x]`  |
| 11    | Split `simulationSystem`        | `[x]`  |
| 12    | Type-safety cleanup             | `[x]`  |
| 13    | Remaining low-impact items      | `[x]`  |
| 14    | Final validation                | `[x]`  |

---

## Phase 0 — Baseline

- [x] **0.1** Run `npm run validate` and record the result (must pass before any changes).
  - Baseline: **passes** (lint + typecheck + build).
- [x] **0.2** Run `npm test` and record the result (baseline test state).
  - Baseline: **244 passed** (~11s).
- [x] **0.3** Skim `ECS_ARCHITECTURE_REVIEW.md` end to end; note which items you will defer.

## Phase 1 — Hot-path quick wins

### 1.1 Remove per-frame debug query/logging + fix error handling — review items 2 & 15

- [x] Remove `query(world, [])` and both `logger.info` debug lines in `src/scene/systems/visualization.ts` (lines ~31–39).
- [x] Replace `throw new Error("OH NO")` with a graceful early return and `logger.warn`.
- [x] Resolve the terrain entity once (init observer or `registerQuery`) instead of re-querying every frame.
  - Done: removed the empty query and debug logs; kept the single `query(world, [Terrain])` per frame and deferred the `registerQuery` caching to Phase 5 so the change sets stay separate.
- [x] Acceptance: no `query(world, [])` and no per-frame `logger.info` remain in `visualization.ts`; missing terrain does not throw.
- [x] Validate.

### 1.2 Only reassign materials on change — review item 4

- [x] In `src/scene/systems/material.ts`, assign `mesh.material` only when it differs from `getMaterial(materialId)`.
- [x] Acceptance: an unchanged `MaterialRef.ref` produces no assignment; changing it still updates the mesh.
- [x] Validate.

### 1.3 Remove `console.log`/`Date.now()` from `animalSystem` — review item 14

- [x] Delete or rewrite the debug block at `src/scene/systems/animal.ts:324` to use `logger` and `world.gameTime` (no `console.log`, no `Date.now()`).
  - Done: deleted the block (it was redundant debug output).
- [x] Acceptance: no `console.log` or `Date.now()` remain in `animal.ts`.
- [x] Validate.

### 1.4 Move `fpsSystem` counters into the world context — review item 16

- [x] Add `frameCount`/`fpsUpdateTime` fields to `createGameWorldContext()` in `src/context.ts`.
- [x] Rewrite `src/world/systems/fps.ts` to read/write those fields; remove module-level `let`s.
- [x] Acceptance: `fps.ts` has no module-level mutable state; FPS still updates ~every 500ms of game time.
- [x] Validate.

## Phase 2 — Per-frame allocations

### 2.1 Hoist allocations in `sunBackgroundSystem` — review item 8

- [x] In `src/scene/systems/sunBackground.ts`, hoist `daySkyColor`/`nightSkyColor` to module scope.
- [x] Reuse a module-scope `THREE.Color` for the lerp result instead of allocating per frame.
- [x] Cache the ambient-light reference instead of scanning `scene.children` every frame (resolve on first use; guard if absent).
- [x] Acceptance: no `new THREE.Color()` inside the per-frame path; no per-frame `scene.children` scan for the ambient light.
- [x] Validate.

### 2.2 Hoist allocations in `starfieldSystem` — review item 8

- [x] In `src/scene/systems/starfield.ts`, hoist the orbit-axis `THREE.Vector3` to module scope.
- [x] Acceptance: no per-frame `new THREE.Vector3`.
- [x] Validate.

## Phase 3 — Move animal state into ECS

### 3.1 Introduce `AnimalBehaviour` component — review item 1

- [x] Add `AnimalBehaviour` (f32 fields: `wanderAngle`, `secondsSinceDirectionChange`, `secondsSinceDeposit`, `depositIntervalSeconds`, `depositWindowSeconds`) to `src/components/components.ts`.
- [x] Add the component in `src/world/factories/animal.ts` (`createAnimal`) with initial random values matching current behavior.
- [x] Rewrite `src/scene/systems/animal.ts` to read/write `AnimalBehaviour` fields; delete `animalBehaviourState` and `getBehaviourState`.
- [x] Add `observe(world, onRemove(AnimalBehaviour))` cleanup only if still needed after the component move (usually none).
  - Not needed: the component is plain f32 arrays, so `resetWorld`/entity removal already clears it.
- [x] Update `tests/unit/animal.test.ts` so behavior assertions read component data and remain deterministic.
- [x] Acceptance: no module-level `Map` for animal behaviour; save/load resets behaviour correctly; existing animal tests pass.
- [x] Validate.

### 3.2 Verify serialization round-trip

- [x] Confirm `AnimalBehaviour` is picked up by the serializer in `src/storage.ts` (it filters `Object.values(Components)`).
  - Confirmed: `AnimalBehaviour` is an exported component object, so the filter includes it.
- [x] Add/adjust a test proving behaviour fields survive save → load.
  - Added `tests/unit/animal.test.ts` › `Animal behaviour state › survives a storage round-trip` (bitecs snapshot serializer/deserializer).
- [x] Acceptance: after load, no entity inherits a recycled id's stale behaviour.
- [x] Validate.

## Phase 4 — Resource cache lifecycle

### 4.1 Clean up per-entity mesh instances — review item 3

- [x] Register `onRemove(MeshRef, Renderable)` → `disposeMeshInstance(entity$)` where a factory exists (extend `src/scene/systems/init/renderable.ts`).
  - Already registered there; verified it removes from the scene and disposes the instance.
- [x] Ensure `createMeshInstance` disposes any existing instance for a reused id before overwriting (`src/scene/resources/meshInstances.ts`).
- [x] Acceptance: removing an entity disposes its instance; no stale mesh returned for a recycled id.
- [x] Validate.
- [x] Test: `tests/unit/meshInstances.test.ts` › `disposes a previous instance when a recycled id is reused`.

### 4.2 Clean up per-entity viewpoint cameras — review item 3

- [x] Register `onRemove(Viewpoint)` → `removeViewpointCamera(entity$)`.
  - Added `src/scene/systems/init/viewpointCamera.ts`, wired into `sceneInitSystem`.
- [x] Acceptance: removing a viewpoint forgets its camera.
- [x] Validate.
- [x] Test: `tests/unit/viewpoint.test.ts` › `removing a viewpoint forgets its camera`.

### 4.3 Reset hook for load

- [x] Add a reset path for `entityInstances`/`viewpointCameras` and call it from `deserializeWorld` in `src/storage.ts`.
  - **Done via a scene resource holder.** Added `setSceneResource`/`getSceneResource`/`resetSceneResource` to `src/scene/resources.ts` (set in `createSceneResource`), plus `src/scene/systems/resetSceneForLoad.ts` with three hooks wired into `deserializeWorld`:
    - `detachSceneForLoad(world)` (before `resetWorld`): walks the pre-load entities and detaches their meshes/objects through the new `detachMeshRef`/`detachObjectRef` helpers extracted from `init/renderable.ts`, forgets viewpoint cameras, and calls the new `disposeAllMeshInstances(scene)` for any leftover per-entity instance.
    - `reinitSceneObservers(world)` (after `resetWorld`, before deserialization): re-runs `initRenderables`, `hiddenInitSystem`, `viewpointCameraInitSystem`, `cameraLookInitSystem`, so the deserializer's `addComponent` calls fire the `onAdd` observers and build fresh instances on the recycled ids.
    - `restoreSceneInstances(world)` (after deserialization): rebuilds each restored viewpoint's first-person camera from the `Position`/`Orientation` the snapshot carried, since a camera is created by its factory rather than an observer.
  - The hooks are no-ops when no scene exists, so the scene-less storage unit fixture still loads.
- [x] Acceptance: after load, no pre-load cached mesh/camera remains for a recycled id.
- [x] Validate.
- [x] Test: `tests/unit/resetSceneForLoad.test.ts` — detaches pre-load meshes/cameras and rebuilds fresh ones; no-op without a scene.

## Phase 5 — Query caching

### 5.1 Cache queries with `registerQuery` — review item 5

- [x] For each per-frame `query(...)` in `positionSystem`, `materialSystem`, `animalSystem`, `visualizationSystem`, and `selection`, register the query once and iterate its cached dense set.
  - Added `src/utils/queryCache.ts` (`getQuery`/`resetQueryCache`): a per-world `WeakMap` keyed by the call site's module-scope term array, returning a `Query` registered once with `registerQuery`. `getQuery` calls `commitRemovals(world)` first, matching what `query()` does before it reads.
  - Call sites converted: `POSITION_MESH_TERMS`, `MATERIAL_MESH_TERMS`, `ANIMAL_TERMS`, `TERRAIN_TERMS`, `RENDERABLE_TERMS`, `SELECTED_TERMS`.
  - `queryCheckEntity` is not exported from `bitecs` (only `registerQuery`/`query`/`commitRemovals` are), so the single-entity terrain lookup uses the cached query's `dense[0]` instead.
- [x] Acceptance: no per-frame `query()` call rebuilds a hash; behavior unchanged.
  - Same hazard as 4.3: `resetWorld` clears bitecs's query registry, so `deserializeWorld` now calls `resetQueryCache()` right after `resetWorld(world)`; the next frame re-registers against the deserialized entities. Without that hook a cached query would keep handing back its pre-reset dense set.
- [x] Validate.
- [x] Test: `tests/unit/queryCache.test.ts` — reuses one query per world; tracks add/remove; `resetQueryCache` re-registers after `resetWorld`.

## Phase 6 — Shared-mesh observers

### 6.1 Reference-count / guard shared mesh observers — review item 6

- [x] In `src/scene/systems/init/renderable.ts`, only `scene.remove` a shared mesh when no other entity still references it (reference count or track owners).
  - Added `otherRenderableUsesMesh(world, meshId, removedEntity$)`: scans `getAllEntities(world)` with `hasComponent` and `MeshRef.ref` equality. Reads world state rather than module bookkeeping, so a `resetWorld` cannot leave a stale count behind.
- [x] In `src/scene/systems/init/hidden.ts`, route through `resolveEntityMesh` and guard `hasMeshInstanceFactory` so per-entity instances can be hidden individually.
  - Both `hideSystem` and `showSystem` now use `resolveEntityMesh(entity$, meshId)`, which returns the entity's own instance for per-entity mesh types and the shared cached mesh otherwise; the stray `as string` cast was removed.
- [x] Acceptance: hiding/removing one entity does not affect another entity sharing the same cached mesh.
- [x] Validate.
- [x] Test: `tests/unit/renderable.test.ts` — a shared mesh stays in the scene while another owner remains and detaches on the last removal; `Hidden` toggles a per-entity animal instance.

**Note:** the `viewpoint.test.ts` orientation test was made robust against a terrain mesh another test file leaves in the shared object cache (Playwright reuses a Node worker across test files). It now compares the camera's horizontal heading to the look point instead of the terrain-tilted full forward vector.

## Phase 7 — Selection raycast

### 7.1 Raycast the scene once, map back to entity — review item 9

- [x] In `src/renderer/systems/init/selection.ts`, replace the per-entity `intersectObject` loop in `pickEntityAt` with a single raycast pass plus an object→entity reverse lookup.
  - Resolves each renderable entity's object once, skips hidden ones, raycasts them in one `intersectObjects(candidates, true)` pass (hits come back nearest-first), then walks each hit up to its owning entity.
  - Deviation from the literal instruction: the pass is over the resolved entity objects, not `scene.children`, so unmanaged scene objects (water, clouds, helpers) are not raycast. Same "only renderable entities" semantics as before.
- [x] Keep nearest-hit-wins and hidden-object skipping semantics.
- [x] Update `tests/unit/selection.test.ts` if the contract changes.
  - `pickEntityAt` is now exported so the pick can be tested directly; added a test for nearest-hit and hidden-skip. The component contract tests are unchanged.
- [x] Acceptance: right-click selection still picks the nearest renderable entity.
- [x] Validate.
- [x] Test: `tests/unit/selection.test.ts` › `pickEntityAt picks the nearest renderable entity, skipping hidden ones`.

## Phase 8 — Save/load performance

### 8.1 Faster base64 conversion — review item 11

- [x] Replace the char-by-char `arrayBufferToBase64`/`base64ToArrayBuffer` in `src/storage.ts` with a chunked conversion.
  - Moved both helpers into `src/utils/base64.ts` (storage.ts now imports them) so they can be unit-tested without pulling in the GPU/shader modules that `storage.ts` imports (`@/shaders/*?raw`, which only resolve under Vite).
  - `arrayBufferToBase64` builds one `String.fromCharCode` per 0x8000-byte chunk and `join`s them, instead of `binary += ...` per byte; `base64ToArrayBuffer` decodes in the same chunk stride.
- [x] Acceptance: save/load round-trip still restores state; conversion is no longer O(n) string concatenation.
  - `storage.ts` still calls the same two helpers, now imported.
- [x] Validate.
- [x] Test: `tests/unit/storage.test.ts` — round-trip at 0/1/32767/32768/32769/65536 bytes; malformed base64 throws.

## Phase 9 — Arrow-function convention sweep

### 9.1 Convert `function` declarations to arrow consts — review item 13

- [x] Convert `createAnimal`, `createTerrain`, `createSunSphere`, `createSunLight` (world factories).
  - Already arrow consts (converted during the earlier phases).
- [x] Convert `getCurrentMaterial` in `visualization.ts` and move it above its use (or to its own module).
  - Already an arrow const, and already defined above `visualizationSystem`.
- [x] Convert `initGameUI`/`renderGameUI` in `src/ui/ui.tsx`.
  - Already arrow consts.
- [x] Convert the debug material factories in `src/nodes/material/debug/`.
  - Already arrow consts.
- [x] Convert the remaining `async function` declarations in `src/utils/debugUtils.ts` (`renderToConsole`, `getRenderedDataURL`, `renderMultipleToConsole`, `exampleWithInlineShader`, `exampleInlineShader`, `exampleDebugMaterials`).
- [x] Acceptance: no `function` declarations remain in `src/` (grep for `^export function`/`^function`).
  - Verified: the only remaining matches are prose comments.
- [x] Validate.

## Phase 10 — Explicit resource injection

### 10.1 Thread resources instead of globals — review item 7

- [x] Inventory the module-level singletons (`_renderer`, `waterSimulation`, `controls`, `serializer`, `globalGameClock`, `organicMatterDepositor`, `surfaceMaterialTexture`, `_terrainStateManager`, `_terrainPaintingManager`, `_watershedHighlightManager`).
  - Found all ten, plus two more module-level mutable holders in the same init module (`cloudSphereSystem`, `surfaceEvolution`). The keyboard-camera controller is also a module singleton, but the review's item 7 scopes the fix to the ten named resources; it is deferred (see Phase 14).
- [x] Introduce a `resources` object (or hang them on the world context) and pass it through system signatures.
  - Added `src/resources.ts`: a `GameResources` type and `createGameResources()` holder, attached to the world lazily under a non-enumerable `Symbol("demoviz.resources")` (so `JSON.stringify`/`Object.assign` on the save/load path never see or clobber it). `getGameResources(world)` creates it on first use, so a system or test always finds a holder with absent resources left null.
  - Accessors `getWaterSimulation`/`getCloudSphereSystem`/`getSurfaceEvolution` read the simulation resources the world owns.
  - Every listed resource now hangs on the world and is read through a world-parameterized getter: `getRenderer(world)`, `getControls(world)`/`updateControls(world, dt)`, `getGameClock(world)`, `getOrganicMatterDepositor(world)`, `getSurfaceMaterialTexture(world)`, `getTerrainStateManager(world)`, `getTerrainPaintingManager(world)`, `getWatershedHighlightManager(world)`, and `getGameResources(world).serializer`.
- [x] Convert callers and tests; drop the global setters where possible.
  - Creators take the world: `createRendererResource(world)`, `createCameraControlsResource(world, camera, domElement)`, `createSimulationResource(world, renderer, savedTextures?)`, `createTerrainStateManager(world)`, `createTerrainPaintingManager(world)`, `createWatershedHighlightManager(world)`.
  - Setters now take the world (`setOrganicMatterDepositor(world, ...)`, `setSurfaceMaterialTexture(world, ...)`), so no module-level mutable holder remains for the ten resources; `disposeCameraControls(world)` reads the world's controls.
  - Converted callers in `src/index.ts`, `src/storage.ts` (`initSerializers(world)` stores the serializer on the world; the save path reads `getGameResources(world).serializer`), `src/ui/GameUI.tsx`, `src/renderer/systems/{rendererSyncSystem,simulation}.ts`, `src/renderer/systems/init/{camera,addWater,simulation}.ts`, `src/scene/systems/{animal,sceneSyncSystem,watershed}.ts`, and the terrain managers.
  - Converted tests: `tests/unit/animal.test.ts` (`useGrassyTerrain(world)`/`recordDeposits(world)`), `tests/test-keyboard-camera.ts` (builds the rig's controls from its own world; `updateControls(rig.world, ...)`), `tests/test-terrain-save-load.ts` (creates a world for the state manager).
- [x] Acceptance: systems no longer depend on init order for resources; tests set up resources explicitly.
  - Systems read resources from the `world` they are handed; a test publishes a texture/depositor/simulation onto the world it just built instead of into a module global.
- [x] Validate.
  - `npm run validate` passes (lint, typecheck, build); unit suite 259 passed.

## Phase 11 — Split `simulationSystem`

### 11.1 Decompose the god-function — review item 12

- [x] Split `src/renderer/systems/simulation.ts` into `uniformSyncSystem`, `cloudSystem`, and `terrainGeometrySystem` (or similar).
  - `src/renderer/systems/terrainGeometrySystem.ts`: forwards the per-frame simulation parameters (erosion/repose/relax), runs `waterSimulation.compute`, folds the frame into `surfaceEvolution.step`, and rebuilds the terrain mesh from the height render target.
  - `src/renderer/systems/uniformSyncSystem.ts`: samples the tracked wind and crop gust trail once, binds the water/testing/reflections/height-viz/slope material uniforms and the dynamic height map / simulation textures, and sets the cloud compute shader's weather for the next pass.
  - `src/renderer/systems/cloudSystem.ts`: draws the cloud spheres (`update`, weather colour, add mesh).
  - Deleted the old `simulation.ts`.
- [x] Register them in `rendererSyncSystem` in the required order with an order comment.
  - Order: `terrainGeometrySystem` (commit the frame's textures) → `uniformSyncSystem` (bind those textures, set next pass's cloud weather) → `cloudSystem` (draw the spheres). The comment in `rendererSyncSystem` explains why each system reads only textures written before it.
- [x] Acceptance: each new system has one responsibility; rendering behavior unchanged.
  - The simulation parameters, compute, surface evolution and geometry rebuild stay in one pass; the uniform block moved wholesale after the compute pass (the pre-compute uniform writes were display-material uniforms the compute never read); the cloud compute weather is still set after `compute`, so it still lands on the next pass.
- [x] Validate.
  - `npm run validate` passes; unit suite 259 passed. The two source-reading tests (`cropGusts.test.ts`, `windForecast.test.ts`) now read `uniformSyncSystem.ts`, where the tracked-wind assertions moved.

## Phase 12 — Type-safety cleanup

### 12.1 Remove string→enum casts — review item 18

- [x] Type `MeshRef.ref`/`MaterialRef.ref`/`ObjectRef.ref` as their enum unions and remove the casts.
  - `src/components/components.ts` now declares `ref: str([]) as MeshEnum[]` / `MaterialEnum[]` / `GeneralObjectEnum[]` (a one-time narrowing cast where the string store is created), so `MeshRef.ref[entity$]` and friends read as the enum member everywhere.
  - Removed the call-site casts in `selection.ts`, `addWater.ts`, `cameraLook.ts`, `hidden.ts`, `renderable.ts`, `position.ts`, `material.ts`, `visualization.ts`, and dropped the now-unused `MeshEnum`/`MaterialEnum`/`ResourceEnum`/`GeneralObjectEnum` imports.
- [x] Acceptance: no `as MeshEnum`/`as MaterialEnum`/`as ResourceEnum` casts remain; `npm run typecheck` passes.
  - The only remaining `as <Enum>` uses are the three definition-site casts in `components.ts`.
- [x] Validate.
  - `npm run validate` passes; unit suite 247 passed.

## Phase 13 — Remaining low-impact items

- [x] **13.1** Resolve `selectedEntity$` vs `Selected` duplication (review item 17) — pick one source of truth.
  - Chose the `Selected` tag as the single source of truth. Dropped the `selectedEntity$` context field (`src/context.ts`) and its assignments in `src/renderer/systems/init/selection.ts`.
  - `src/ui/EntityInspector.tsx` now derives the inspected id from `getQuery(world, SELECTED_TERMS).dense[0]`, keeping the `hasComponent(...)` stale-id guard.
- [x] **13.2** Make `Name` debug-only or lazily added (review item 19).
  - `Name` now only lives on entities whose label is user-set and persistent (viewpoints, read by `ViewpointControls`); it is no longer added by the purely debug factories (`camera`, `sunLight`, `sunSphere`, `terrain`, `downslopeArrows`, `starfield`, `animal`).
  - `EntityInspector` derives a display label from the entity's kind tag (`Terrain`/`Animal`/`Camera`) and falls back to `Entity <id>`; the `materialSystem` debug log now prints the entity id instead of `Name.value`.
- [x] **13.3** Simplify the component filter in `src/storage.ts` (review item 20); drop the `instanceof Function` check.
  - The serializer now takes `Object.values(Components)` directly, with a comment explaining that the module exports only component objects.
- [x] **13.4** Reduce per-animal texture sampling in `animalSystem` (review item 10) if profiling shows it matters.
  - Implemented the review's "precomputed direction tables": the grazing loop's 8 directions and the gradient loop's 8 outer + 4 inner directions are now module-level `{cos,sin}` tables, so the per-animal loops no longer call `Math.cos`/`Math.sin` inline. Behaviour is unchanged (same angles, same order).
  - The coarser cached-grass-mask variant is deferred: `getMaterialAtPosition` is a CPU `Float32Array` lookup (no GPU readback), ~40 reads per animal per frame at ~4 animals, and no profiling evidence shows it matters.
- [x] Validate after each sub-item.
  - `npm run validate` passes after 13.1–13.4; unit suite 247 passed.

## Phase 14 — Final validation

- [x] **14.1** Run `npm run validate` (lint + typecheck + build) and confirm it passes.
  - `npm run validate` passes.
- [x] **14.2** Run `npm run validate-final` (`validate` + tests) and confirm it passes.
  - `npm run validate-final` passes; unit suite 259 passed.
- [x] **14.3** Confirm no `console.log`, no classes, and no `function` declarations remain in `src/`.
  - No class syntax and no `function` declarations remain in TypeScript source (the only matches are prose/examples in `*.md`).
  - `console.log` remains only in `src/utils/debugUtils.ts`, a deliberate, unused browser-console image renderer whose CSS-styled image output the pino `logger` cannot express; no system or application module logs with `console.log`. This one exception is recorded in the review update below.
- [x] **14.4** Update `ECS_ARCHITECTURE_REVIEW.md` (or delete it) to reflect what was fixed vs deferred.
  - Added a "Remediation status" table to the review covering all twenty items, plus the deferred notes (keyboard-camera singleton, cached grass mask, `debugUtils.ts` console exception).
- [x] **14.5** Confirm the working tree contains only intended changes; commit with a conventional message and no `Co-authored-by:` trailer.
  - `git status` shows only the Phase 10/11 source changes, the three new systems, `src/resources.ts`, and the review/checklist updates; the earlier phases are already committed. Committed as `refactor(ecs): hang resources on the world and split simulationSystem` (no `Co-authored-by:` trailer).

---

## Definition of done

A task is done only when:

1. The change is implemented and matches the project conventions (no classes, arrow
   functions, absolute imports, typed — no `any`/`unknown`).
2. Behavior-affecting changes have a unit test (happy path + edge/error case where feasible).
3. `npm run validate` passes.
4. The task's acceptance criteria above are met.
5. The checklist entry is marked `[x]`.
