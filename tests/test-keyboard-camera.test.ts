import { test } from "./testUtils";

/** Scenarios the fixture runs; see the counts it checks itself against in `test-keyboard-camera.ts`. */
const SCENARIO_COUNT = 7;

test("keyboard camera control runs without errors", async ({ page }) => {
  // The scene's keyboard flight is one controller wired to one camera and one set of orbit controls, and none of
  // that needs the scene: `test-keyboard-camera.ts` builds the same rig the scene wires up and steps control
  // frames at it, so nothing waits on how fast the browser renders.
  //
  // That matters more here than anywhere else in this suite. Loading the real page and pressing keys against it
  // spent the entire timeout: the scene draws on SwiftShader at about six frames a second with the main thread
  // inside the frame throughout, so each Playwright call cost 0.4s to 2.8s and the ten 180ms key holds between
  // them usually spanned no frame at all - slow, and never actually proving a held key moved the camera.
  await page.goto("/tests/test-keyboard-camera.html");

  // The marker carries the number of scenarios that actually finished, and every one of them asserts that a held
  // key moves the camera the way its binding says. Waiting for all of them rather than "more than zero" keeps a
  // half-running rig from reading as green.
  await page.waitForFunction(
    (expected: number) =>
      Number(document.body.dataset.keyboardCameraTestsComplete ?? "0") >=
      expected,
    SCENARIO_COUNT,
  );
});
