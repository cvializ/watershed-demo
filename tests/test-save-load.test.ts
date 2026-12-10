import { test } from "./testUtils";

test("save/load button sequence should work correctly", async ({ page }) => {
  // The scene's Save Game / Load Game buttons call nothing but `saveToWorldStorage` and `loadFromWorldStorage`, and
  // loading the whole scene to click them would spend the entire time budget - or more - compiling shaders and
  // filling height fields before the buttons are even clickable. So this runs the same two calls, against a world
  // built out of the components the game really saves, in the fixture page that TESTING.md reserves for it.
  await page.goto("/tests/test-save-load.html");

  // The client module throws on any broken invariant, so reaching its completion marker means every cycle really
  // round-tripped. A thrown error fails this test via the console/page error fixture in testUtils, exactly as it
  // does for the other suites.
  //
  // The marker carries the number of scenarios that actually finished (the client asserts that count itself), and
  // this waits for all three rather than "more than zero": a snapshot bug can leave one cycle green while another
  // silently restores nothing, so partial completion must not read as green.
  await page.waitForFunction(
    () =>
      Number(document.body.dataset.saveLoadTestsComplete ?? "0") >= 3,
    null,
  );
});
