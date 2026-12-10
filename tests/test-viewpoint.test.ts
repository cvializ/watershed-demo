import { test } from "./testUtils";

/** Scenarios the fixture runs; see the counts it checks itself against in `test-viewpoint.ts`. */
const SCENARIO_COUNT = 4;

test("add a first-person viewpoint and view the scene from it", async ({
  page,
}) => {
  // The scene's Viewpoints panel is one React component reading one world field, and none of that needs the scene:
  // `test-viewpoint.ts` mounts the panel against a small world seeded the way the app seeds it, so nothing waits on
  // terrain, GPU systems, or shaders before the picker is interactive. Loading the real page instead spends the
  // whole timeout compiling shaders and filling height fields before the panel can be clicked.
  await page.goto("/tests/test-viewpoint.html");

  // The marker carries the number of scenarios that actually finished, and every one of them asserts that choosing a
  // stand point writes the world field the scene renders from. Waiting for all of them rather than "more than zero"
  // keeps a half-running panel from reading as green.
  await page.waitForFunction(
    (expected: number) =>
      Number(document.body.dataset.viewpointTestsComplete ?? "0") >= expected,
    SCENARIO_COUNT,
  );
});
