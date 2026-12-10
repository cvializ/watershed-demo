import type { PollutantSpeciesId } from "@/gpu/waterFlowSimulation/variables/createGpuWaterQuality";
import type { SurfaceMaterialType } from "@/scene/resources/textures/surfaceMaterial";

export const createGameWorldContext = () => ({
  gameTime: 0,
  fps: 0,
  // Frames counted since the last FPS sample and the game time that sample was
  // taken at, used by fpsSystem. Kept on the context so a load resets them with
  // the rest of the world instead of carrying them in module state.
  frameCount: 0,
  fpsUpdateTime: 0,
  showVelocity: true, // Mode 4 (Water Flow) shows velocity by default; modes 5 and 7 hide it
  erosionRate: 0.01,
  reposeAngle: 60, // Degrees - angle of repose for granular relaxation
  relaxRate: 0.25, // Fraction of over-steepened drop relocated per pass
  lastVizMode: 4, // Default to Water Flow mode
  visualizationMode: 4, // Default to Water Flow mode
  sunAngle: 0,
  sunSpeed: 0.5, // Radians per second
  // Whole sun orbits completed since the simulation started (or since the
  // last load). Incremented each time sunAngle wraps past 2π, so a long
  // frame cannot skip a day. Serializable, so save/load keeps the count.
  dayCount: 0,
  sunPosition: {
    x: 0,
    y: 0,
    z: 0,
  },
  cameraPosition: {
    x: 15,
    y: 12,
    z: 15,
  },
  cameraTarget: {
    x: 0,
    y: 0,
    z: 0,
  },
  cameraZoom: 2.5,
  // Pause state
  isPaused: false,
  // Terrain painting state
  terrainPaintingEnabled: false,
  terrainBrushMaterial: "bareDirt" as SurfaceMaterialType,
  terrainBrushRadius: 2.0,
  // Watershed highlight tool: when on, traces the area draining into the disc
  // of terrain around the cursor and paints it red.
  watershedHighlight: false,
  // Water quality state: which substance the Water Quality view (visualizationMode 7) shows
  pollutantSpecies: 0 as PollutantSpeciesId,
  // Entity currently right-clicked and shown in the inspector pane, or -1 for none.
  selectedEntity$: -1,
  // Entity that is the active first-person viewpoint (rendered from), or -1 to
  // use the default overhead orbit camera. Set from the Viewpoints UI.
  activeViewpoint$: -1,
  // When true, left-clicking the terrain places a new first-person viewpoint
  // at the clicked point (aimed back at the current camera) instead of adding
  // water. Toggled from the Viewpoints UI.
  viewpointPlacementEnabled: false,
  // Weather state: cloud simulation parameters
  cloudWindX: 0.1,
  cloudWindY: 0.05,
  // How many seconds the wind takes to ease between wherever the two wind
  // sliders are aimed and wherever they are aimed next. See
  // src/core/windForecast.ts.
  windChangeInterval: 3,
  cloudSpeed: 0.1,
  cloudScale: 1.5,
  cloudDensity: 0.7,
  cloudColorR: 0.95,
  cloudColorG: 0.98,
  cloudColorB: 1.0,
});

export const togglePause = (world: GameWorldContext): void => {
  world.isPaused = !world.isPaused;
};

/**
 * Set the visualization mode and update showVelocity accordingly.
 * This ensures that when a material is selected, its variable values are properly initialized.
 *
 * Mode 4 (Water Flow) - Shows velocity by default
 * Mode 5 (Water height) - Hides velocity, shows blue water
 * Mode 7 (Water Quality) - Hides velocity, shows blue water with substance overlay
 * Mode 8 (Reflections) - Shows water with a mirror-like surface, velocity irrelevant
 */
export const setVisualizationMode = (
  world: GameWorldContext,
  mode: number,
): void => {
  world.visualizationMode = mode;
  // Modes 5, 7 and 8 have no velocity overlay to show
  world.showVelocity = mode !== 5 && mode !== 7 && mode !== 8;
};

export type GameWorldContext = ReturnType<typeof createGameWorldContext>;
