import { test } from "./testUtils";

test("terrain geometry state should round-trip through save/load", async ({
  page,
}) => {
  // The scene's Save Game / Load Game buttons eventually only call `saveTerrainGeometryState` and
  // `restoreTerrainGeometryState`, and loading the whole scene to click them would spend the entire one-second
  // budget - or more - compiling shaders and filling height fields before the buttons are even clickable. So this
  // runs the same round trip against a stand-in terrain mesh in the fixture page that TESTING.md reserves for it.

  // The client module throws on any broken invariant, so reaching its completion marker means every cycle really
  // round-tripped. A thrown error fails this test via the console/page error fixture in testUtils, exactly as it
  // does for the other suites.
  await page.goto("/tests/test-terrain-save-load.html");

  // The marker carries the number of scenarios that actually finished (the client asserts that count itself), and
  // this waits for all three rather than "more than zero": a snapshot bug can leave one cycle green while another
  // silently restores nothing, so partial completion must not read as green.
  await page.waitForFunction(
    () =>
      Number(document.body.dataset.terrainSaveLoadTestsComplete ?? "0") >= 3,
    null,
  );
});
