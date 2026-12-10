# TESTING.md

Hear me out.

This is a somewhat duplicative approach, but it scales well so please try to keep it intact as you make changes.

## The idea

This is the event sequence.

1. We run `npm run test`, which calls `playwright test`
2. Playwright finds the `test-foo-bar.test.ts` files and runs them
3. The test files import a special `test` function (see `tests/testUtils.ts`) that will fail the test on client errors.
4. The test file calls `page.goto` which renders the corresponding `test-foo-bar.html` fixture page.
5. The HTML file's only job is calling the corresponding `test-foo-bar.ts` file.
6. The code in `test-foo-bar.ts` builds the smallest fixture the functionality needs and runs the scenarios against it, importing the client-side `test` utility (see `tests/clientTestUtils.ts`) for the semantic wrapper.
7. Any thrown assertion or failed expectation fails the test.
8. GPU compute tests need to call `gpuCompute.compute();` at the end to run the logic
9. When every scenario finishes, the client module sets a completion marker on `document.body.dataset`; the `.test.ts` spec waits for it (see "Completion markers").

And ALL of this is because:

I found it difficult to call the functions-under-test in the `.test.ts` file.

## Load only what the test needs

The full app scene is expensive to boot: it compiles shaders and fills height fields before any
control is clickable, and under software rendering the frame loop runs the main thread for the
whole timeout. So the fixture page should load the smallest subset the functionality actually
touches - a stand-in for the heavy dependency, not the real thing:

- **Terrain**: register a small `PlaneGeometry` through `setMesh(MeshEnum.Terrain, ...)` instead of
  the real heightfield. `getTerrainHeightAt` reports nothing to stand on when no terrain is
  registered, so anything that only reads it to sit an object on the ground still works.
- **Renderer / GPU**: build a `GPUComputationRenderer` at a small width and a mini-graph of the
  variables under test, with synthetic passthrough fixtures for the rest, instead of the full
  512² simulation.
- **Camera / controls**: build the same rig the scene wires up (a camera, `OrbitControls` on it,
  and the resource factories) and step control frames directly rather than waiting on the render
  loop.
- **UI**: mount just the component under test against a minimal world
  (`createWorld(createGameWorldContext())`), not the whole `GameUI`.
- **Storage**: use a world built out of the components the game really saves; `storage.ts` skips the
  GPU and terrain checkpoints when there is no renderer to take them from.

`test-index.test.ts` is the one deliberate exception: it calls `page.goto("/")` because its whole job
is proving the real app boots. Leave it there; everything else should point at a `test-*.html`
fixture.

Assert against the world and the objects directly in the client module rather than through the
rendered scene. It is the same functionality with none of the rendering cost.

## Step frames, don't wait on them

Do not drive slow interactions from Playwright against a page that renders at a few frames per
second. A key hold measured in `page.keyboard.press(code, { delay: ... })` can span no frame at all,
so it costs the budget without proving a held key was ever applied, and one `page.click` on a heavy
page can cost seconds.

Instead, run the scenario in the client module and step the frames yourself. `updateKeyboardCamera`
and `updateControls` are called once per frame in the app, so calling them in a loop gives each key
exactly the frames its own ramp needs, whatever rate the browser renders at. Hold each key on its
own too - the intent sum clamps, so holding opposite keys together would cancel that axis out.

## Completion markers

A fixture page runs several scenarios. Each scenario does its work, asserts, and increments a
`completedScenarios` counter only after its assertions pass - a throw inside one skips the
increment, so the marker proves work rather than that a statement was reached.

- The client module ends with `document.body.dataset.<name>TestsComplete = String(completedScenarios);`
  and asserts `completedScenarios === SCENARIO_COUNT` itself.
- The `.test.ts` spec waits for `Number(document.body.dataset.<name>TestsComplete ?? "0") >= SCENARIO_COUNT`
  (never "more than zero"): a bug can leave one scenario green while another silently restores
  nothing, and partial completion must not read as green.
- Keep the marker name and the expected count in sync between the two files; a short comment in the
  spec pointing at the fixture is the reminder.

## GPU compute tests

GPU compute tests need to call `gpuCompute.compute();` at the end to run the logic.
