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

| Phase | Scope | Status |
| ----- | ----- | ------ |
| 0 | Baseline | `[x]` |
| 1 | Hot-path quick wins | `[x]` |
| 2 | Per-frame allocations | `[x]` |
| 3 | Move animal state into ECS | `[ ]` |
| 4 | Resource cache lifecycle | `[ ]` |
| 5 | Query caching | `[ ]` |
| 6 | Shared-mesh observers | `[ ]` |
| 7 | Selection raycast | `[ ]` |
| 8 | Save/load performance | `[ ]` |
| 9 | Arrow-function convention sweep | `[ ]` |
| 10 | Explicit resource injection | `[ ]` |
| 11 | Split `simulationSystem` | `[ ]` |
| 12 | Type-safety cleanup | `[ ]` |
| 13 | Remaining low-impact items | `[ ]` |
| 14 | Final validation | `[ ]` |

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

- [ ] Add `AnimalBehaviour` (f32 fields: `wanderAngle`, `secondsSinceDirectionChange`, `secondsSinceDeposit`, `depositIntervalSeconds`, `depositWindowSeconds`) to `src/components/components.ts`.
- [ ] Add the component in `src/world/factories/animal.ts` (`createAnimal`) with initial random values matching current behavior.
- [ ] Rewrite `src/scene/systems/animal.ts` to read/write `AnimalBehaviour` fields; delete `animalBehaviourState` and `getBehaviourState`.
- [ ] Add `observe(world, onRemove(AnimalBehaviour))` cleanup only if still needed after the component move (usually none).
- [ ] Update `tests/unit/animal.test.ts` so behavior assertions read component data and remain deterministic.
- [ ] Acceptance: no module-level `Map` for animal behaviour; save/load resets behaviour correctly; existing animal tests pass.
- [ ] Validate.

### 3.2 Verify serialization round-trip

- [ ] Confirm `AnimalBehaviour` is picked up by the serializer in `src/storage.ts` (it filters `Object.values(Components)`).
- [ ] Add/adjust a test proving behaviour fields survive save → load.
- [ ] Acceptance: after load, no entity inherits a recycled id's stale behaviour.
- [ ] Validate.

## Phase 4 — Resource cache lifecycle

### 4.1 Clean up per-entity mesh instances — review item 3

- [ ] Register `onRemove(MeshRef, Renderable)` → `disposeMeshInstance(entity$)` where a factory exists (extend `src/scene/systems/init/renderable.ts`).
- [ ] Ensure `createMeshInstance` disposes any existing instance for a reused id before overwriting (`src/scene/resources/meshInstances.ts`).
- [ ] Acceptance: removing an entity disposes its instance; no stale mesh returned for a recycled id.
- [ ] Validate.

### 4.2 Clean up per-entity viewpoint cameras — review item 3

- [ ] Register `onRemove(Viewpoint)` → `removeViewpointCamera(entity$)`.
- [ ] Acceptance: removing a viewpoint forgets its camera.
- [ ] Validate.

### 4.3 Reset hook for load

- [ ] Add a reset function for `entityInstances`/`viewpointCameras` and call it from `loadFromWorldStorage` in `src/storage.ts`.
- [ ] Acceptance: after load, no pre-load cached mesh/camera remains for a recycled id.
- [ ] Validate.

## Phase 5 — Query caching

### 5.1 Cache queries with `registerQuery` — review item 5

- [ ] For each per-frame `query(...)` in `positionSystem`, `materialSystem`, `animalSystem`, `visualizationSystem`, and `selection`, register the query once at module scope and iterate its cached dense set (or use `queryCheckEntity` for single-entity lookups).
- [ ] Acceptance: no per-frame `query()` call rebuilds a hash; behavior unchanged.
- [ ] Validate.

## Phase 6 — Shared-mesh observers

### 6.1 Reference-count / guard shared mesh observers — review item 6

- [ ] In `src/scene/systems/init/renderable.ts`, only `scene.remove` a shared mesh when no other entity still references it (reference count or track owners).
- [ ] In `src/scene/systems/init/hidden.ts`, route through `resolveEntityMesh` and guard `hasMeshInstanceFactory` so per-entity instances can be hidden individually.
- [ ] Acceptance: hiding/removing one entity does not affect another entity sharing the same cached mesh.
- [ ] Validate.

## Phase 7 — Selection raycast

### 7.1 Raycast the scene once, map back to entity — review item 9

- [ ] In `src/renderer/systems/init/selection.ts`, replace the per-entity `intersectObject` loop in `pickEntityAt` with a single `intersectObjects(scene.children, true)` plus an object→entity reverse lookup.
- [ ] Keep nearest-hit-wins and hidden-object skipping semantics.
- [ ] Update `tests/unit/selection.test.ts` if the contract changes.
- [ ] Acceptance: right-click selection still picks the nearest renderable entity.
- [ ] Validate.

## Phase 8 — Save/load performance

### 8.1 Faster base64 conversion — review item 11

- [ ] Replace the char-by-char `arrayBufferToBase64`/`base64ToArrayBuffer` in `src/storage.ts` with a chunked conversion (or `FileReader`/`Blob`).
- [ ] Acceptance: save/load round-trip still restores state; conversion is no longer O(n) string concatenation.
- [ ] Validate.

## Phase 9 — Arrow-function convention sweep

### 9.1 Convert `function` declarations to arrow consts — review item 13

- [ ] Convert `createAnimal`, `createTerrain`, `createSunSphere`, `createSunLight` (world factories).
- [ ] Convert `getCurrentMaterial` in `visualization.ts` and move it above its use (or to its own module).
- [ ] Convert `initGameUI`/`renderGameUI` in `src/ui/ui.tsx`.
- [ ] Convert the debug material factories in `src/nodes/material/debug/`.
- [ ] Acceptance: no `function` declarations remain in `src/` (grep for `^export function`/`^function`).
- [ ] Validate.

## Phase 10 — Explicit resource injection

### 10.1 Thread resources instead of globals — review item 7

- [ ] Inventory the module-level singletons (`_renderer`, `waterSimulation`, `controls`, `serializer`, `globalGameClock`, `organicMatterDepositor`, `surfaceMaterialTexture`, `_terrainStateManager`, `_terrainPaintingManager`, `_watershedHighlightManager`).
- [ ] Introduce a `resources` object (or hang them on the world context) and pass it through system signatures.
- [ ] Convert callers and tests; drop the global setters where possible.
- [ ] Acceptance: systems no longer depend on init order for resources; tests set up resources explicitly.
- [ ] Validate.

## Phase 11 — Split `simulationSystem`

### 11.1 Decompose the god-function — review item 12

- [ ] Split `src/renderer/systems/simulation.ts` into `uniformSyncSystem`, `cloudSystem`, and `terrainGeometrySystem` (or similar).
- [ ] Register them in `rendererSyncSystem` in the required order with an order comment.
- [ ] Acceptance: each new system has one responsibility; rendering behavior unchanged.
- [ ] Validate.

## Phase 12 — Type-safety cleanup

### 12.1 Remove string→enum casts — review item 18

- [ ] Type `MeshRef.ref`/`MaterialRef.ref`/`ObjectRef.ref` as their enum unions (or numeric `ref` ids) and remove the `as MeshEnum`/`as MaterialEnum`/`as ResourceEnum` casts.
- [ ] Acceptance: no `as MeshEnum`/`as MaterialEnum`/`as ResourceEnum` casts remain; `npm run typecheck` passes.
- [ ] Validate.

## Phase 13 — Remaining low-impact items

- [ ] **13.1** Resolve `selectedEntity$` vs `Selected` duplication (review item 17) — pick one source of truth.
- [ ] **13.2** Make `Name` debug-only or lazily added (review item 19).
- [ ] **13.3** Simplify the component filter in `src/storage.ts` (review item 20); drop the `instanceof Function` check.
- [ ] **13.4** Reduce per-animal texture sampling in `animalSystem` (review item 10) if profiling shows it matters.
- [ ] Validate after each sub-item.

## Phase 14 — Final validation

- [ ] **14.1** Run `npm run validate` (lint + typecheck + build) and confirm it passes.
- [ ] **14.2** Run `npm run validate-final` (`validate` + tests) and confirm it passes.
- [ ] **14.3** Confirm no `console.log`, no classes, and no `function` declarations remain in `src/`.
- [ ] **14.4** Update `ECS_ARCHITECTURE_REVIEW.md` (or delete it) to reflect what was fixed vs deferred.
- [ ] **14.5** Confirm the working tree contains only intended changes; commit with a conventional message and no `Co-authored-by:` trailer.

---

## Definition of done

A task is done only when:

1. The change is implemented and matches the project conventions (no classes, arrow
   functions, absolute imports, typed — no `any`/`unknown`).
2. Behavior-affecting changes have a unit test (happy path + edge/error case where feasible).
3. `npm run validate` passes.
4. The task's acceptance criteria above are met.
5. The checklist entry is marked `[x]`.
