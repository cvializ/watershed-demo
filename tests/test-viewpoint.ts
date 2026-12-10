import { createWorld, hasComponent, query, type World } from "bitecs";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";

import { Name, Viewpoint } from "@/components/components";
import { createGameWorldContext, type GameWorldContext } from "@/context";
import { ViewpointControls } from "@/ui/ViewpointControls";
import { createViewpoint } from "@/world/factories/viewpoint";

import { test } from "./clientTestUtils.ts";

// What the scene's Viewpoints panel does, with the scene left in the editor.
//
// The panel is one React component reading one world field: it lists the
// `Viewpoint` entities as options, and choosing one writes `world.activeViewpoint$`
// so the scene renders from that stand point. Nothing on that path needs WebGL, a
// renderer, a terrain mesh, or the GPU water simulation - `createViewpoint` reads
// the terrain height only to sit the camera on the ground, and with no terrain
// registered `getTerrainHeightAt` reports nothing to stand on, so the camera sits
// at eye height over the origin. That is what fits the project's five-second
// budget: booting the scene spends more than that compiling shaders and filling
// height fields before the panel is even interactive.
//
// The world is seeded the way `worldInitSystem` seeds it, so the picker opens with
// the same three stand points the real page shows and a freshly added viewpoint is
// named "Viewpoint 4" rather than "Viewpoint 1". The app re-renders the panel every
// frame through `renderGameUI`, so after each interaction that mutates the world the
// fixture re-renders it too - that frame is what puts the new selection in the DOM.

/** The stand points the app seeds in `worldInitSystem`, mirrored so the picker matches the real page. */
const SEEDED_VIEWPOINTS = [
  {
    stand: { x: 12, z: 12 },
    look: { x: 0, z: 0 },
    name: "South-east overlook",
  },
  { stand: { x: -14, z: 6 }, look: { x: 0, z: 0 }, name: "West ridge" },
  { stand: { x: 6, z: -15 }, look: { x: 0, z: 0 }, name: "North clearing" },
];

/** The React root type, so the fixture can hand it back for a re-render. */
type Root = ReturnType<typeof createRoot>;

/** The mounted panel and the world behind it, plus the elements the scenarios drive. */
type PanelFixture = {
  world: World<GameWorldContext>;
  container: HTMLDivElement;
  root: Root;
  select: HTMLSelectElement;
  addButton: HTMLButtonElement;
  hint: HTMLElement;
};

const assert = (condition: boolean, message: string): void => {
  if (!condition) {
    throw new Error(message);
  }
};

/** Render the panel once, synchronously, so the DOM is there the moment the call returns. */
const renderPanel = (root: Root, world: World<GameWorldContext>): void => {
  flushSync(() => {
    root.render(createElement(ViewpointControls, { world }));
  });
};

/** The picker, or a throw: every scenario reads it. */
const requireSelect = (container: HTMLElement): HTMLSelectElement => {
  const select =
    container.querySelector<HTMLSelectElement>("#viewpoint-select");
  if (!select) {
    throw new Error("the panel did not render #viewpoint-select");
  }
  return select;
};

/** The add button, or a throw: the add scenario clicks it. */
const requireAddButton = (container: HTMLElement): HTMLButtonElement => {
  const button = container.querySelector<HTMLButtonElement>("#add-viewpoint");
  if (!button) {
    throw new Error("the panel did not render #add-viewpoint");
  }
  return button;
};

/** The "Now viewing:" hint, found by its leading text rather than by an id it does not carry. */
const requireHint = (container: HTMLElement): HTMLElement => {
  const hint = Array.from(container.querySelectorAll("div")).find((element) =>
    (element.textContent ?? "").startsWith("Now viewing:"),
  );
  if (!hint) {
    throw new Error("the panel did not render its 'Now viewing:' hint");
  }
  return hint;
};

/** A small world seeded the way the app seeds it, plus the panel mounted against it. */
const createFixture = (): PanelFixture => {
  const world = createWorld(createGameWorldContext());
  SEEDED_VIEWPOINTS.forEach((seed) => createViewpoint(world, seed));

  const container = document.createElement("div");
  document.body.append(container);

  const root = createRoot(container);
  renderPanel(root, world);

  return {
    world,
    container,
    root,
    select: requireSelect(container),
    addButton: requireAddButton(container),
    hint: requireHint(container),
  };
};

/** Unmount the panel and drop its container, so the next scenario starts from a clean document. */
const disposeFixture = (fixture: PanelFixture): void => {
  fixture.root.unmount();
  fixture.container.remove();
};

/** Every viewpoint entity in the world, in the order the panel lists them. */
const viewpointEids = (world: World<GameWorldContext>): readonly number[] =>
  Array.from(query(world, [Viewpoint]));

/**
 * Pick an option the way the select does: set the value, fire the `change` React
 * listens for, then re-render - the frame the app runs every tick, which is what
 * reflects the new active viewpoint back into the DOM.
 */
const chooseViewpoint = (fixture: PanelFixture, entity$: number): void => {
  fixture.select.value = String(entity$);
  fixture.select.dispatchEvent(new Event("change", { bubbles: true }));
  renderPanel(fixture.root, fixture.world);
};

/** Click "Add Viewpoint (random)" and re-render, the frame the app runs every tick. */
const addViewpoint = (fixture: PanelFixture): void => {
  fixture.addButton.click();
  renderPanel(fixture.root, fixture.world);
};

// Scenarios that actually finished. A throw inside one skips its increment, so the marker the Playwright spec waits
// for is evidence of work rather than of a statement having executed.
let completedScenarios = 0;
const SCENARIO_COUNT = 4;

await test("the panel opens on the overhead view and lists the seeded stand points", () => {
  const fixture = createFixture();
  const seeded = viewpointEids(fixture.world);

  assert(
    fixture.select.value === "-1",
    "the picker should open on Overhead rather than a stand point",
  );
  assert(
    fixture.world.activeViewpoint$ === -1,
    "the world should open with no viewpoint active",
  );
  assert(
    (fixture.hint.textContent ?? "").startsWith("Now viewing: Overhead"),
    `the hint should name the overhead view, got ${String(fixture.hint.textContent)}`,
  );

  // One Overhead option plus one per seeded entity, each keyed by its id and labelled with its Name, so a viewpoint
  // added later cannot be confused with a seed.
  assert(
    fixture.select.options.length === seeded.length + 1,
    `the picker should list one Overhead option plus ${String(seeded.length)} stand points, got ${String(
      fixture.select.options.length,
    )}`,
  );
  seeded.forEach((entity$, index) => {
    const option = fixture.select.options[index + 1];
    assert(
      option.value === String(entity$),
      "each seeded viewpoint should be an option keyed by its entity id",
    );
    assert(
      option.text === Name.value[entity$],
      "each seeded option should be labelled with its Name",
    );
  });

  disposeFixture(fixture);
  completedScenarios += 1;
});

await test("adding a viewpoint switches the view to it", () => {
  const fixture = createFixture();
  const before = viewpointEids(fixture.world).length;

  addViewpoint(fixture);

  const entity$ = fixture.world.activeViewpoint$;
  assert(entity$ >= 0, "adding a viewpoint did not make one active");
  assert(
    hasComponent(fixture.world, entity$, Viewpoint),
    "the newly active entity should carry the Viewpoint tag",
  );
  assert(
    viewpointEids(fixture.world).length === before + 1,
    "adding a viewpoint should add exactly one entity",
  );

  assert(
    fixture.select.value === String(entity$),
    "the picker should switch to the new viewpoint",
  );
  const option = fixture.select.options[fixture.select.selectedIndex];
  assert(
    option !== undefined,
    "the picker should have the new viewpoint selected",
  );
  assert(
    option.text === Name.value[entity$],
    "the selected option should be labelled with the new viewpoint's Name",
  );
  assert(
    /^Viewpoint \d+$/.test(option.text),
    `a freshly added viewpoint should be named Viewpoint N, got ${option.text}`,
  );
  assert(
    (fixture.hint.textContent ?? "").includes(`Now viewing: ${option.text}`),
    `the hint should name the new viewpoint, got ${String(fixture.hint.textContent)}`,
  );

  disposeFixture(fixture);
  completedScenarios += 1;
});

await test("choosing a seeded viewpoint makes it the active view", () => {
  const fixture = createFixture();
  const seeded = viewpointEids(fixture.world);
  const ridge$ = seeded[1];

  chooseViewpoint(fixture, ridge$);

  assert(
    fixture.world.activeViewpoint$ === ridge$,
    "choosing a viewpoint should make it active",
  );
  assert(
    fixture.select.value === String(ridge$),
    "the picker should show the chosen viewpoint",
  );
  assert(
    (fixture.hint.textContent ?? "").includes("Now viewing: West ridge"),
    `the hint should name the chosen viewpoint, got ${String(fixture.hint.textContent)}`,
  );

  disposeFixture(fixture);
  completedScenarios += 1;
});

await test("choosing overhead returns to the default camera", () => {
  const fixture = createFixture();
  const seeded = viewpointEids(fixture.world);

  // Start on a stand point so switching back is a real change rather than a no-op that would pass by default.
  chooseViewpoint(fixture, seeded[0]);
  assert(
    fixture.world.activeViewpoint$ === seeded[0],
    "the fixture should be viewing a stand point before switching back",
  );

  chooseViewpoint(fixture, -1);

  assert(
    fixture.world.activeViewpoint$ === -1,
    "choosing Overhead should clear the active viewpoint",
  );
  assert(
    fixture.select.value === "-1",
    "the picker should be back on Overhead",
  );
  assert(
    (fixture.hint.textContent ?? "").startsWith("Now viewing: Overhead"),
    `the hint should be back on the overhead view, got ${String(fixture.hint.textContent)}`,
  );

  disposeFixture(fixture);
  completedScenarios += 1;
});

assert(
  completedScenarios === SCENARIO_COUNT,
  `only ${String(completedScenarios)} of ${String(
    SCENARIO_COUNT,
  )} viewpoint scenarios completed`,
);

document.body.dataset.viewpointTestsComplete = String(completedScenarios);
