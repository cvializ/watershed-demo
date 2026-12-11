# Performance Review — Implementation Checklist

Companion to the performance review of the per-frame path
(`src/index.ts` → `createLoopResource` → `worldSyncSystem` / `sceneSyncSystem` /
`rendererSyncSystem` / `renderGameUI`). Work top to bottom; each task is a small,
independently verifiable change set. Do not batch unrelated tasks.

## How to use this checklist

- `[ ]` = not started, `[~]` = in progress, `[x]` = done and validated.
- One task per change set. Keep diffs focused (see `AGENTS.md`).
- After every task that changes code: run `npm run validate` (lint + typecheck + build).
  Do not mark a task `[x]` until it passes.
- Tasks that touch behavior should add/adjust a unit test under `tests/unit/`.
- Measure before and after: the in-app FPS readout (`world.fps`), plus a browser
  DevTools Performance profile, so each change is backed by a frame-time delta.
- Project constraints that apply throughout: no classes, arrow functions only,
  absolute imports from `src/`, no barrel files, no `any`/`unknown`, no `console.log`
  (use `src/utils/logger.ts`).

## Progress legend

| Phase | Scope                                    | Status |
| ----- | ---------------------------------------- | ------ |
| 0     | Baseline                                 | `[x]`  |
| 1     | Per-frame GPU readback + terrain rebuild | `[x]`  |
| 2     | React UI render cadence                  | `[ ]`  |
| 3     | Per-frame raycasts                       | `[ ]`  |
| 4     | Surface material paint + upload          | `[ ]`  |
| 5     | Redundant per-frame work                 | `[ ]`  |
| 6     | Low-impact allocations and dead code     | `[ ]`  |
| 7     | Final validation                         | `[ ]`  |

---

## Phase 0 — Baseline

- [x] **0.1** Run `npm run validate` and record the result (must pass before any changes).
  - Passed: lint + typecheck + build all green.
- [x] **0.2** Run `npm run validate-final` and record the test state (baseline).
  - Passed: 259/259 Playwright tests green.
- [x] **0.3** Capture a baseline frame-time profile (DevTools Performance, ~10s idle
      with the default scene) and note the dominant frame costs. Record them here.
  - Baseline notes: captured with a CDP V8 CPU profile + `requestAnimationFrame`
    interval collector on `/` (~10 s after an 8 s warm-up) in headless Chromium.
    Absolute frame time is not representative here because headless WebGL falls
    back to SwiftShader: mean frame ~218 ms (~4.6 fps), p50 ~226 ms, so the GPU
    driver dominates. Main-thread CPU self-time shares (the useful signal):
    GPU→CPU readback `readPixels` **20.8%**, GPU driver `getParameter`/`program`
    ~74%, React `jsxDEV` 0.8%, `computeVertexNormals` 0.8%,
    `fromBufferAttribute` 0.6%, `surfaceEvolution.integrateWetMemory` 0.2%,
    `updateTerrainGeometryFromRenderTarget` 0.1%, `surfaceMaterial.paint` ~0.03%.
    Dominant controllable frame costs: the synchronous 512² readback + full-vertex
    rebuild + `computeVertexNormals`, then the per-frame React render.

## Phase 1 — Per-frame GPU readback + terrain rebuild

Critical: `updateTerrainGeometryFromRenderTarget` runs every frame from
`src/renderer/systems/terrainGeometrySystem.ts:70-78` and does a synchronous
GPU→CPU readback, a 4 MB allocation, a full-vertex loop, and a full-mesh normal
recompute. `src/scene/systems/updateTerrainGeometry.ts`.

### 1.1 Reuse the readback buffer

- [x] Stop allocating `new Float32Array(heightMapSize * heightMapSize * 4)` at
      `updateTerrainGeometry.ts:40` on every call. Allocate once and reuse it (e.g.
      accept a `Float32Array` argument from the caller, or hold it in a module-level
      scratch keyed to the size).
  - Done: a module-level scratch keyed to the live positions array holds the
    readback buffer (and the applied-heights buffer); a geometry swap discards
    and reallocates it. `resetTerrainGeometryUpdateState()` resets it for tests.
- [x] Acceptance: no per-frame allocation for the pixel buffer; a heap snapshot
      shows no growth over several seconds of running.
  - Covered by `tests/unit/terrainGeometryUpdate.test.ts` (same buffer instance
    across rebuilds).
- [x] Validate.

### 1.2 Throttle the geometry rebuild

- [x] Only rebuild mesh geometry when the simulation output actually changed, or on a
      fixed cadence (e.g. every N frames). The height field changes every frame, so a
      cadence-based throttle is acceptable; document the chosen interval.
  - Done: `TERRAIN_REBUILD_INTERVAL_FRAMES = 4` in `updateTerrainGeometry.ts`
    (~15 Hz at 60 fps). Readback, vertex loop and normals are skipped on the
    frames in between.
- [x] Acceptance: rebuild runs at most once per chosen interval; terrain still
      visibly follows erosion and painted height edits.
  - Covered by the cadence test; painted edits still land within one interval.
- [x] Validate.

### 1.3 Avoid needless normal recompute

- [x] Skip `geometry.computeVertexNormals()` (`updateTerrainGeometry.ts:94`) when the
      heights did not change this rebuild.
  - Done: `writeVertexHeights` compares each final vertex height against the last
    applied height and returns whether anything changed; normals are recomputed
    only on a changed rebuild (the first rebuild always writes every vertex).
- [x] Acceptance: an unchanged rebuild does not recompute normals; a changed rebuild
      still updates them.
  - Covered by the normal-recompute test.
- [x] Validate.

### 1.4 Remove per-vertex object allocation in the edit lookup

- [x] `terrainHeightEditor.getEditAt` (`createTerrainHeightEditing.ts`) calls
      `worldToUV`, which returns a fresh `{u, v}` object per call → ~25,921 objects/frame.
      Inline the UV math in `getEditAt` (and in the per-vertex loop where practical).
  - Done: `getEditAt` computes `u`/`v` inline; `paint` keeps `worldToUV` (called
    once per stroke, not per vertex).
- [x] Acceptance: no per-vertex object allocation in the rebuild loop; edit lookup
      results are unchanged.
  - Existing `terrainHeightEditing.test.ts` still green; the edit is applied on top
    of the sampled height in the rebuild test.
- [x] Validate.

Post-Phase-1 profile: `readPixels` self-time 20.8% → **6.8%** (matches the 4-frame
cadence) and `computeVertexNormals` 0.8% → **0.2%**; `jsxDEV` unchanged ~0.9%
(next phase's target).

## Phase 2 — React UI render cadence

High: `src/index.ts:33` calls `renderGameUI(world)` every frame and
`src/ui/ui.tsx:20` re-renders the whole tree with no throttle or memoization.

### 2.1 Stop rendering React from rAF

- [ ] Drive `renderGameUI` from a low cadence (e.g. 10–20 Hz) or only when a displayed
      value changes, not once per animation frame.
- [ ] Acceptance: React render count drops to the chosen cadence; the UI still shows
      live FPS/day/sun/wind values.
- [ ] Validate.

### 2.2 Remove the duplicate inspector and hoist static data

- [ ] Delete the duplicate `<EntityInspector world={world} />` at
      `src/ui/GameUI.tsx:169` (it is rendered twice, `:167` and `:169`).
- [ ] Hoist `_materialOptions` (`GameUI.tsx:69`) and static style objects out of the
      component body.
- [ ] Acceptance: one inspector instance; static arrays/styles created once.
- [ ] Validate.

### 2.3 Cache the viewpoint query and scratch vectors

- [ ] Replace `query(world, [Viewpoint])` in `src/ui/ViewpointControls.tsx:31` with the
      cached `getQuery(world, VIEWPOINT_TERMS)` (module-level terms constant).
- [ ] Reuse a scratch `THREE.Vector3` in `src/ui/CompassIndicator.tsx:77` instead of
      allocating one per render.
- [ ] Acceptance: no uncached `query(...)` per render; no per-render `Vector3`
      allocation in the compass.
- [ ] Validate.

### 2.4 Memoize the UI subtree (optional follow-up)

- [ ] If the cadence alone does not recover enough frame time, split `GameUI` into
      memoized subcomponents so unchanged panes do not reconcile.
- [ ] Acceptance: measured frame-time improvement; no visual regressions.
- [ ] Validate.

## Phase 3 — Per-frame raycasts

High: the terrain painting system raycasts the 51,200-triangle terrain mesh every
frame (`src/terrain/systems/terrainPaintingSystem.ts:310` → `:237`), and the
watershed manager raycasts it every frame while enabled.

### 3.1 Replace the cursor raycast with heightfield math

- [ ] Derive the cursor's terrain position with the existing grid/height sampler
      (`src/scene/resources/meshes/terrainHeightSampler.ts`), or raycast only on pointer
      movement, instead of `raycaster.intersectObject(terrainMesh)` every frame.
- [ ] Acceptance: no full-mesh raycast on idle frames; cursor material readout still
      tracks the hovered texel.
- [ ] Validate.

### 3.2 Gate the watershed work on cursor-cell change

- [ ] In `src/terrain/WatershedHighlightManager.ts`, check the cursor cell before
      copying all 25,921 heights and running `sameHeights`, so a parked cursor does no
      full-array work.
- [ ] Acceptance: same-cell hovers do no height copy/compare/raycast; moving to a new
      cell still retraces.
- [ ] Validate.

## Phase 4 — Surface material paint + upload

High: `src/scene/resources/textures/surfaceMaterial.ts:284-305` scans all 512²
texels per stroke and re-uploads the full 4 MB texture. Driven per-frame by grazing
(`src/scene/systems/animal.ts:284-291`).

### 4.1 Bound the paint loop to the brush

- [ ] Walk only the brush bounding box (clamped to `[0, size)`), mirroring
      `createTerrainHeightEditor.paint`, instead of `for py 0..size` / `for px 0..size`.
- [ ] Acceptance: paint cost scales with brush radius, not grid size; painted disc is
      identical to before.
- [ ] Validate.

### 4.2 Reduce texture upload cost

- [ ] Upload only the changed region (`texture.addUpdateRange` / partial upload) rather
      than flagging the whole 4 MB texture dirty on every stroke.
- [ ] Acceptance: strokes no longer re-upload the full texture; painting still shows.
- [ ] Validate.

### 4.3 Speed up material lookup

- [ ] Replace `materialTypeForId`'s `reduce` closure
      (`src/scene/resources/textures/surfaceMaterial.ts`) with a small lookup/rounding
      function, since the animal system calls `getMaterialAtPosition` up to 40× per animal
      per frame.
- [ ] Acceptance: same nearest-id result; no per-call reducer closure.
- [ ] Validate.

## Phase 5 — Redundant per-frame work

### 5.1 Sample the wind once per frame

- [ ] `uniformSyncSystem` (`src/renderer/systems/uniformSyncSystem.ts:62`) and
      `GameUI` (`src/ui/GameUI.tsx:38`) both call `trackWind` at the same game time. Sample
      once and share the result (e.g. cache on the world).
- [ ] Acceptance: `trackWind` runs once per frame; the UI and shaders see the same wind.
- [ ] Validate.

### 5.2 Hoist shadow-matrix scratch objects

- [ ] `src/scene/systems/shadowMapUpdate.ts:45-51` allocates `new THREE.Matrix4()` and
      clones the shadow view/projection matrices each frame. Reuse module-level scratch
      matrices and `multiplyMatrices`.
- [ ] Acceptance: no per-frame matrix allocation/clone; shadow uniforms unchanged.
- [ ] Validate.

### 5.3 Gate the debug-only compute variable

- [ ] The `testing` variable is always rendered by `gpuCompute.compute()` and
      `updateTesting(gameTime)` runs every frame
      (`src/gpu/waterFlowSimulation/createGpuWaterFlowSimulation.ts:439`), but its texture
      is only used in visualization mode 6 (`TestingSimulation`). Remove it outside debug
      builds, or document why the fixed pass is kept.
- [ ] Acceptance: no unused 512² pass in production; mode 6 still works if the variable
      is kept behind a debug flag.
- [ ] Validate.

## Phase 6 — Low-impact allocations and dead code

- [ ] Remove or stabilize `getSurfaceMaterialTexture()` in
      `createGpuWaterFlowSimulation.ts:472` — it returns `new THREE.Texture()` per call and
      is unused (would leak a texture per call if wired up).
- [ ] Avoid the per-frame `logger.debug({ gameTime }, ...)` object allocation in
      `terrainGeometrySystem.ts`, or keep it behind an explicit debug flag.
- [ ] Avoid the fresh params object passed to `updateFromUI` each frame in
      `sceneSyncSystem.ts` / `rendererSyncSystem.ts` (reuse a scratch object).
- [ ] Acceptance: no dead texture factory; no per-frame log-object allocation in the
      default path; no per-frame params allocation.
- [ ] Validate.

## Phase 7 — Final validation

- [ ] **7.1** Run `npm run validate` (lint + typecheck + build) and confirm it passes.
- [ ] **7.2** Run `npm run validate-final` (`validate` + tests) and confirm it passes.
- [ ] **7.3** Re-profile and record the frame-time delta against the Phase 0 baseline.
- [ ] **7.4** Confirm no new `any`/`unknown`, no classes, no `console.log`, and no
      barrel files were introduced.
- [ ] **7.5** Confirm the working tree contains only intended changes; commit with a
      conventional message and no `Co-authored-by:` trailer.

---

## Definition of done

A task is done only when:

1. The change is implemented and matches the project conventions (no classes, arrow
   functions, absolute imports, typed — no `any`/`unknown`).
2. Behavior-affecting changes have a unit test (happy path + edge/error case where
   feasible).
3. `npm run validate` passes.
4. The task's acceptance criteria above are met.
5. The checklist entry is marked `[x]`.
