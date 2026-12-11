import type { OrbitControls } from "three/addons/controls/OrbitControls.js";

import { createWorld, hasComponent, type World } from "bitecs";
import * as THREE from "three";

import { Orientation, Position } from "@/components/components";
import { createGameWorldContext, type GameWorldContext } from "@/context";
import {
  createCameraControlsResource,
  updateControls,
} from "@/renderer/resources/camera";
import {
  createKeyboardCameraResource,
  disposeKeyboardCamera,
  updateKeyboardCamera,
} from "@/renderer/resources/keyboardCamera";
import { getViewpointCamera } from "@/scene/resources/viewpoint";
import { createViewpoint } from "@/world/factories/viewpoint";

import { test } from "./clientTestUtils.ts";

// What the keyboard actually does to the camera, run against a stand-in rig instead of the scene.
//
// The controller needs three things only: a camera, OrbitControls sitting on it, and the world that says which
// viewpoint is active. `createCameraControlsResource`/`createKeyboardCameraResource` hand back whatever is
// registered, so this builds the same pair the scene wires up on `onAdd(Camera)` - an orthographic camera over the
// origin, damping on, the same zoom and polar limits - and drives it with key events plus stepped control frames.
// That is what fits the project's five-second budget: on the real page the scene draws on SwiftShader at about six
// frames a second with the main thread inside the frame the whole time, so every Playwright action costs between
// half a second and nearly three (one `page.click` on the viewpoint panel measured 2.8s), and the `holdKey` delays
// of 180ms usually spanned no frame at all - the holds spent the budget without proving a held key was ever
// applied.
//
// Frames are stepped here rather than waited on, so each key gets the frames its own ramp needs
// (`rampRatePerSecond` is 12, so 30 frames at 1/30 clears the ramp and runs most of it at full speed) whatever
// rate the browser renders at. And each key is held on its own: `sumIntents` clamps the sum of held keys, so
// holding W with S, or Q with E, would cancel that axis out of the test.

/** One control frame's delta: 30fps, under the 50ms ceiling `clampFrameDelta` trusts. */
const FRAME_SECONDS = 1 / 30;

/** Frames a held key gets, which is more than the 12/s ramp needs to reach full speed. */
const HOLD_FRAMES = 30;

/** Frames of nothing held, so a release's glide-out has run out before the next key is measured. */
const SETTLE_FRAMES = 30;

/** How long it takes to pin a clamped axis, hence the longer holds on the zoom and tilt keys. */
const CLAMP_FRAMES = HOLD_FRAMES * 4;

/** Every key the controller claims, in the pairs that own one control axis each. */
const BOUND_CODES = [
  "KeyW",
  "KeyS",
  "KeyA",
  "KeyD",
  "KeyQ",
  "KeyE",
  "KeyR",
  "KeyF",
  "KeyZ",
  "KeyX",
];

/** Keys with no binding, which must reach the page untouched. */
const UNBOUND_CODES = ["KeyG", "KeyC", "Digit1"];
/** Where the eye stands, where its pivot sits, and the offset from the pivot to the eye. */
type EyeState = {
  camera: THREE.Vector3;
  pivot: THREE.Vector3;
  offset: THREE.Vector3;
};

/** The camera, the controls on it, the keyboard controller, and the world they read. */
type CameraRig = {
  camera: THREE.OrthographicCamera;
  controls: OrbitControls;
  controller: ReturnType<typeof createKeyboardCameraResource>;
  world: World<GameWorldContext>;
};

const assert = (condition: boolean, message: string): void => {
  if (!condition) {
    throw new Error(message);
  }
};

// Scenarios that actually finished: a throw inside one skips its increment, so the marker the spec waits on proves
// work rather than that a statement was reached.
let completedScenarios = 0;
const SCENARIO_COUNT = 7;

/** Where the eye and its pivot stand right now, with the offset between them. */
const eyeState = (rig: CameraRig): EyeState => {
  const camera = rig.camera.position.clone();
  const pivot = rig.controls.target.clone();

  return { camera, pivot, offset: camera.clone().sub(pivot) };
};

/** The bearing the eye holds relative to its pivot, in the flat ground plane. */
const bearing = (state: EyeState): number =>
  Math.atan2(state.offset.z, state.offset.x);

/** Round to thousandths, so a failure names a shortfall rather than a float's tail. */
const round = (value: number): number => Math.round(value * 1000) / 1000;

/**
 * The rig the scene builds when the camera entity appears: an orthographic camera over the origin with orbit
 * controls on it and keyboard flight wired to both. No renderer, scene or terrain, none of which the controller
 * looks at - with no terrain registered `getTerrainHeightAt` reports nothing to stand on, so the "never sink below
 * the floor" clamp is a no-op.
 */
const createRig = (): CameraRig => {
  // The keyboard controller is a module singleton whose factory ignores a second call, so tear down whatever the
  // previous scenario left behind before building a fresh pair. The orbit controls live on the world, so a freshly
  // created world starts with none.
  disposeKeyboardCamera();

  const camera = new THREE.OrthographicCamera(-50, 50, 50, -50, 0.1, 4000);
  camera.position.set(15, 12, 15); // the context's default overhead position
  camera.up.set(0, 1, 0);
  camera.lookAt(0, 0, 0);
  camera.updateProjectionMatrix();

  const world = createWorld(createGameWorldContext());
  const controls = createCameraControlsResource(
    world,
    camera,
    document.createElement("canvas"),
  );
  const controller = createKeyboardCameraResource(camera, controls, world);

  return { camera, controls, controller, world };
};

/** Run `frames` control frames, feeding the two calls the frame loop runs every frame. The controller updates read module singletons, so only the rig's world is needed here. */
const runFrames = (rig: CameraRig, frames: number): void => {
  for (let frame = 0; frame < frames; frame += 1) {
    updateKeyboardCamera(FRAME_SECONDS);
    updateControls(rig.world, FRAME_SECONDS);
  }
};

/**
 * Press every key in `codes` together, step `frames` control frames, and report which presses the controller
 * claimed via `preventDefault`.
 */
const holdKeys = (
  rig: CameraRig,
  codes: readonly string[],
  frames: number,
): Record<string, boolean> => {
  const claims: Record<string, boolean> = {};

  for (const code of codes) {
    const press = new KeyboardEvent("keydown", {
      code,
      bubbles: true,
      cancelable: true,
    });
    window.dispatchEvent(press);
    claims[code] = press.defaultPrevented;
  }

  runFrames(rig, frames);

  return claims;
};

/** Let go of every key in `codes`, then run out the glide so the next measurement starts from rest. */
const releaseKeys = (
  rig: CameraRig,
  codes: readonly string[],
  settleFrames = SETTLE_FRAMES,
): void => {
  for (const code of codes) {
    window.dispatchEvent(new KeyboardEvent("keyup", { code, bubbles: true }));
  }

  runFrames(rig, settleFrames);
};

/** The camera a viewpoint owns, or a throw: the last scenario has nothing to check without it. */
const requireCamera = (entity$: number): THREE.PerspectiveCamera => {
  const camera = getViewpointCamera(entity$);
  if (!camera) {
    throw new Error(`expected a first-person camera for ${String(entity$)}`);
  }

  return camera;
};

await test("W flies the camera toward where it points and S back again", () => {
  const rig = createRig();
  const start = eyeState(rig);
  const startToPivot = start.camera.distanceTo(start.pivot);

  // Panning moves the eye and its pivot together, so the distance between them holds while the eye closes on the
  // spot the pivot started at. That pair of facts is what says the camera flew along its own view rather than
  // sliding sideways or swinging around the pivot.
  holdKeys(rig, ["KeyW"], HOLD_FRAMES);
  const forward = eyeState(rig);
  assert(
    forward.camera.distanceTo(start.camera) > 1,
    "holding W never moved the camera, so the pan binding is dead",
  );
  assert(
    forward.camera.distanceTo(start.pivot) < startToPivot,
    "holding W did not fly toward where the camera points",
  );
  assert(
    forward.offset.distanceTo(start.offset) < 1e-6,
    "panning changed the eye's offset to its pivot, so the pivot was left behind",
  );

  releaseKeys(rig, ["KeyW"]);
  const atRest = eyeState(rig);
  holdKeys(rig, ["KeyS"], HOLD_FRAMES);
  const back = eyeState(rig);
  assert(
    back.camera.distanceTo(start.pivot) > atRest.camera.distanceTo(start.pivot),
    "holding S did not fly away from where the camera points",
  );

  completedScenarios += 1;
});

await test("A strafes across the view and D brings it back", () => {
  const rig = createRig();
  const start = eyeState(rig);
  const startToPivot = start.camera.distanceTo(start.pivot);

  holdKeys(rig, ["KeyA"], HOLD_FRAMES);
  const left = eyeState(rig);
  const slid = left.camera.distanceTo(start.camera);
  assert(
    slid > 1,
    "holding A never moved the camera, so the strafe binding is dead",
  );
  assert(
    Math.abs(left.camera.distanceTo(start.pivot) - startToPivot) < slid / 2,
    "holding A moved the camera along the view instead of across it",
  );

  releaseKeys(rig, ["KeyA"]);
  holdKeys(rig, ["KeyD"], HOLD_FRAMES);
  const right = eyeState(rig);
  assert(
    right.camera.distanceTo(start.camera) < slid / 2,
    "holding D never brought the camera back across to where A started from",
  );

  completedScenarios += 1;
});

await test("Q orbits the pivot and E reverses at a constant radius", () => {
  const rig = createRig();
  const start = eyeState(rig);

  holdKeys(rig, ["KeyQ"], HOLD_FRAMES);
  const left = eyeState(rig);
  const turnedLeftBy = bearing(left) - bearing(start);
  assert(
    Math.abs(turnedLeftBy) > 0.2,
    `holding Q barely orbited the pivot (turned ${String(
      round(turnedLeftBy),
    )} rad)`,
  );
  assert(
    Math.abs(left.offset.length() - start.offset.length()) < 1e-6,
    "orbiting changed the eye's distance to the pivot, which orbiting must not do",
  );

  releaseKeys(rig, ["KeyQ"]);
  const settledAt = bearing(eyeState(rig));
  holdKeys(rig, ["KeyE"], HOLD_FRAMES);
  const turnedRightBy = bearing(eyeState(rig)) - settledAt;
  assert(
    Math.sign(turnedRightBy) !== Math.sign(turnedLeftBy),
    "holding E turned the same way as Q instead of back the other way",
  );

  completedScenarios += 1;
});

await test("F tilts the eye up toward top-down and R down toward the horizon", () => {
  const rig = createRig();

  // Held well past the point either key reaches on its own, so the clamps the controls are built with
  // (`minPolarAngle` 0.1, `maxPolarAngle` just under the horizon) are what stop the tilt rather than the ramp
  // running out - and both ends of that range are the same two heights, so a tilt that drifted past a clamp or
  // landed somewhere else than the other key's end would fail these.
  holdKeys(rig, ["KeyF"], CLAMP_FRAMES);
  const raised = rig.camera.position.y;
  assert(raised > 12, "holding F never raised the eye toward top-down");

  releaseKeys(rig, ["KeyF"]);
  holdKeys(rig, ["KeyR"], CLAMP_FRAMES);
  const lowered = rig.camera.position.y;
  assert(lowered < 12, "holding R never lowered the eye toward the horizon");

  // And back up to within a hundredth of the same clamped height it reached before, rather than past it.
  releaseKeys(rig, ["KeyR"]);
  holdKeys(rig, ["KeyF"], CLAMP_FRAMES);
  assert(
    Math.abs(rig.camera.position.y - raised) < 0.01,
    `the tilt came back to ${String(
      round(rig.camera.position.y),
    )} instead of the ${String(round(raised))} it reached the first time`,
  );

  completedScenarios += 1;
});

await test("Z and X zoom between the controls' limits and hold there", () => {
  const rig = createRig();
  rig.camera.zoom = 2.5; // where the context parks the overhead view
  rig.camera.updateProjectionMatrix();

  // Held past where the frustum reaches the control's max, so a clamp rather than a finished ramp is what stops
  // it: the ceiling assertion covers both.
  holdKeys(rig, ["KeyZ"], CLAMP_FRAMES);
  assert(
    rig.camera.zoom === rig.controls.maxZoom,
    `holding Z should pin the zoom at the max ${String(
      rig.controls.maxZoom,
    )}, got ${String(rig.camera.zoom)}`,
  );

  releaseKeys(rig, ["KeyZ"]);
  holdKeys(rig, ["KeyX"], CLAMP_FRAMES);
  assert(
    rig.camera.zoom === rig.controls.minZoom,
    `holding X should pin the zoom at the min ${String(
      rig.controls.minZoom,
    )}, got ${String(rig.camera.zoom)}`,
  );

  completedScenarios += 1;
});

await test("only bound keys reach the camera, and never while typing", () => {
  const rig = createRig();

  // One hold over every key, bound and unbound alike: the controller has to claim exactly the bound half.
  const claims = holdKeys(rig, [...BOUND_CODES, ...UNBOUND_CODES], 1);
  releaseKeys(rig, [...BOUND_CODES, ...UNBOUND_CODES], 0);

  const unclaimed = BOUND_CODES.filter((code) => !claims[code]);
  assert(
    unclaimed.length === 0,
    `these bound keys were never claimed, so their listener is missing: ${unclaimed.join(
      ", ",
    )}`,
  );

  const wronglyClaimed = UNBOUND_CODES.filter((code) => claims[code]);
  assert(
    wronglyClaimed.length === 0,
    `the camera took keys that belong to the page: ${wronglyClaimed.join(", ")}`,
  );

  // A field on the page keeps its keystrokes even when the key is bound, or the first "W" typed into a text box
  // flies the camera instead of filling the field.
  const textField = document.createElement("input");
  document.body.append(textField);
  textField.focus();

  const viewSelect = document.createElement("select");
  document.body.append(viewSelect);
  viewSelect.focus();

  const typed = new KeyboardEvent("keydown", {
    code: "KeyW",
    bubbles: true,
    cancelable: true,
  });
  textField.dispatchEvent(typed);

  const typedIntoSelect = new KeyboardEvent("keydown", {
    code: "KeyZ",
    bubbles: true,
    cancelable: true,
  });
  viewSelect.dispatchEvent(typedIntoSelect);

  assert(
    !typed.defaultPrevented && !typedIntoSelect.defaultPrevented,
    "the camera claimed a keystroke aimed at a field",
  );

  textField.remove();
  viewSelect.remove();

  // And once the controller is disposed - the scene's `onRemove(Camera)` - the keys are the page's again.
  disposeKeyboardCamera();
  assert(
    !holdKeys(rig, ["KeyW"], 1).KeyW,
    "the camera still claimed a bound key after it was disposed",
  );

  completedScenarios += 1;
});

await test("a first-person viewpoint steers from its own keys and keeps the result", () => {
  const rig = createRig();

  const viewpoint$ = createViewpoint(rig.world, {
    stand: { x: 20, z: 0 },
    look: { x: 0, z: 0 },
    name: "West bank",
  });
  rig.world.activeViewpoint$ = viewpoint$;

  const viewpointCamera = requireCamera(viewpoint$);

  // A/D yaw in place and R/F raise and lower, with whatever moved copied onto the entity so a save, or a trip
  // through the dropdown and back, keeps the view rather than resetting it.
  const facing = viewpointCamera.quaternion.clone();
  holdKeys(rig, ["KeyA"], HOLD_FRAMES);
  assert(
    !facing.equals(viewpointCamera.quaternion),
    "holding A never turned the viewpoint, so a stand point cannot look around",
  );
  assert(
    hasComponent(rig.world, viewpoint$, Orientation) &&
      Orientation.w[viewpoint$] === viewpointCamera.quaternion.w,
    "the turn was not written back onto the viewpoint's Orientation, so it would reset next time it is viewed",
  );

  releaseKeys(rig, ["KeyA"]);
  const lowered = viewpointCamera.position.y;
  holdKeys(rig, ["KeyR"], HOLD_FRAMES);
  assert(
    viewpointCamera.position.y > lowered,
    "holding R never raised the viewpoint",
  );
  assert(
    hasComponent(rig.world, viewpoint$, Position) &&
      Position.y[viewpoint$] === viewpointCamera.position.y,
    "the climb was not written back onto the viewpoint's Position, so it would sink back next time it is viewed",
  );

  // The overhead-only axes do nothing from a stand point: orbit and zoom belong to the orbit camera, so a viewer
  // parked on a hill keeps their height while they look around. Let R's lift glide out first, so the height compared
  // is the one at rest rather than mid-glide.
  releaseKeys(rig, ["KeyR"]);
  const heightBefore = viewpointCamera.position.y;
  holdKeys(rig, ["KeyQ", "KeyZ"], HOLD_FRAMES);
  assert(
    Math.abs(viewpointCamera.position.y - heightBefore) < 0.01,
    "a viewpoint-only view should ignore the orbit and zoom keys, which belong to the overhead camera",
  );

  completedScenarios += 1;
});

assert(
  completedScenarios === SCENARIO_COUNT,
  `only ${String(completedScenarios)} of ${String(
    SCENARIO_COUNT,
  )} keyboard camera scenarios completed`,
);

document.body.dataset.keyboardCameraTestsComplete = String(completedScenarios);
