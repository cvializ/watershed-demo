import {
  togglePause,
  setVisualizationMode,
  type GameWorldContext,
} from "@/context";
import { POLLUTANT_SPECIES } from "@/gpu/waterFlowSimulation/variables/createGpuWaterQuality";
import { getGameClock } from "@/renderer/resources/loop";
import { trackWind } from "@/renderer/resources/wind";
import { getWaterSimulation } from "@/resources";
import {
  clearWorldStorage,
  loadFromWorldStorage,
  saveToWorldStorage,
} from "@/storage";
import { getTerrainPaintingManager } from "@/terrain/TerrainPaintingManager";
import { logger } from "@/utils/logger";

import { CompassIndicator } from "./CompassIndicator";
import { EntityInspector } from "./EntityInspector";
import { TerrainPaintingControls } from "./TerrainPaintingControls";
import { ViewpointControls } from "./ViewpointControls";

type GameUiProps = {
  world: GameWorldContext;
};

/**
 * Main game UI component - renders on top of the canvas
 */
export const GameUI = ({ world }: GameUiProps) => {
  // The wind the sky and the field are riding, which is drawn from the two
  // sliders rather than read off them: the pane's job is only to set where the
  // wind is aimed, and the forecast eases towards that over the interval the
  // "change interval" slider dials in. Sampled on the game clock so the
  // displayed numbers are the ones the shaders are being handed.
  const clock = getGameClock(world);
  const wind = trackWind(world, clock === null ? 0 : clock.getTime());

  // Get material under cursor from painting system
  const getMaterialUnderCursor = (): string | null => {
    const manager = getTerrainPaintingManager(world);
    return manager !== null ? manager.getMaterialUnderCursor() : null;
  };

  // Save surface materials from painting system
  const saveSurfaceMaterials = (): boolean => {
    const manager = getTerrainPaintingManager(world);
    if (manager === null) return false;
    const paintingSystem = manager.getPaintingSystem();
    return paintingSystem !== null
      ? paintingSystem.saveSurfaceMaterials()
      : false;
  };

  // Load surface materials from painting system
  const loadSurfaceMaterials = (): boolean => {
    const manager = getTerrainPaintingManager(world);
    if (manager === null) return false;
    const paintingSystem = manager.getPaintingSystem();
    return paintingSystem !== null
      ? paintingSystem.loadSurfaceMaterials()
      : false;
  };
  // Map internal visualization mode numbers to UI labels (not used but kept for reference)
  const _materialOptions: { id: number; label: string }[] = [
    { id: 0, label: "Height Visualization" },
    { id: 1, label: "Slope Visualization" },
    { id: 2, label: "Normal Material (Debug)" },
    { id: 3, label: "Downslope Arrows" },
    { id: 4, label: "Water Flow" },
    { id: 5, label: "Water height" },
    { id: 6, label: "Testing Simulation" },
    { id: 7, label: "Water Quality" },
    { id: 8, label: "Reflections" },
  ];

  // Which substance the Water Quality view tints with. Same ids as the shader channels.
  const pollutantSpeciesOptions = POLLUTANT_SPECIES;

  // Whether the selected species also lives in the ground, said out loud because it changes what the view means:
  // dissolved oxygen is a property of the water and goes blank where water has left, while bacteria and organic
  // matter keep reading on dry ground because the terrain holds its share of them - the latter being what the
  // animals dropped there, and the food the bacteria grow on (see SUBSTANCE_EXCHANGE_RATES and BACTERIA_GROWTH).
  const selectedSpecies = pollutantSpeciesOptions.find(
    (option) => option.id === world.pollutantSpecies,
  );
  const compartmentHint =
    selectedSpecies !== undefined &&
    selectedSpecies.compartments.includes("terrain")
      ? "This substance lives in the water and in the ground: what settles out, and whatever grows there, keeps " +
        "showing while water covers it - and after the water is gone, whatever was banked in the soil stays."
      : "This substance lives only in the water, so it disappears wherever the terrain has dried.";

  const handleMaterialChange = (
    event: React.ChangeEvent<HTMLSelectElement>,
  ) => {
    logger.info(`[game-ui:handleMaterialChange] ${event.target.value}`);
    const value = parseInt(event.target.value, 10);
    setVisualizationMode(world, value);
  };

  const handlePollutantChange = (
    event: React.ChangeEvent<HTMLSelectElement>,
  ) => {
    const speciesId = parseInt(event.target.value, 10);
    const species = pollutantSpeciesOptions.find(
      (option) => option.id === speciesId,
    );
    if (species) {
      world.pollutantSpecies = species.id;
    }
  };

  // Stops every registered emitter; substance already released keeps travelling with the water.
  const handleClearPollutantsClick = () => {
    const waterSimulation = getWaterSimulation(world);
    if (waterSimulation) {
      waterSimulation.clearPollutantSources();
    }
  };

  const handleSaveClick = async () => {
    // Wait until after all systems have run this frame to save
    // This ensures we capture a consistent world state where all systems have applied their updates
    requestAnimationFrame(async () => {
      await saveToWorldStorage(world);
    });
  };

  const handleLoadClick = async () => {
    // Wait until after all systems have run this frame before loading
    // This ensures the world is in a consistent state for deserialization
    requestAnimationFrame(async () => {
      await loadFromWorldStorage(world);
    });
  };

  const handleClearClick = () => {
    clearWorldStorage();
  };

  const handlePauseClick = () => {
    togglePause(world);
  };

  // Toggle the watershed highlight tool. When on, hovering the terrain lights
  // up the whole area draining into the patch of terrain under the cursor.
  const handleWatershedToggle = () => {
    world.watershedHighlight = !world.watershedHighlight;
  };

  return (
    <>
      <TerrainPaintingControls
        world={world}
        paintingSystem={{
          getMaterialUnderCursor,
          saveSurfaceMaterials,
          loadSurfaceMaterials,
        }}
      />
      <CompassIndicator world={world} />
      <EntityInspector world={world} />
      <ViewpointControls world={world} />
      <EntityInspector world={world} />
      <div style={styles.container}>
        <div style={styles.panel}>
          <div style={styles.fpsSection}>
            <span>FPS: {Math.round(world.fps)}</span>
          </div>
          <div style={styles.materialSection}>
            <label htmlFor="material-select" style={styles.materialLabel}>
              Material:
            </label>
            <select
              id="material-select"
              value={world.visualizationMode}
              onChange={handleMaterialChange}
              style={styles.materialDropdown}
            >
              {_materialOptions.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>
          <div style={styles.erosionSection}>
            <span style={styles.label}>Erosion: </span>
            <span style={styles.value}>{world.erosionRate.toFixed(2)}</span>
            <input
              type="range"
              min="0"
              max="0.1"
              step="0.01"
              value={world.erosionRate}
              onChange={(e) => (world.erosionRate = parseFloat(e.target.value))}
              style={styles.slider}
              title="Erosion rate"
            />
          </div>
          <div style={styles.reposeAngleSection}>
            <span style={styles.label}>Repose Angle: </span>
            <span style={styles.value}>{world.reposeAngle.toFixed(0)}°</span>
            <input
              type="range"
              min="0"
              max="70"
              step="1"
              value={world.reposeAngle}
              onChange={(e) => (world.reposeAngle = parseFloat(e.target.value))}
              style={styles.slider}
              title="Angle of repose for terrain relaxation (degrees)"
            />
          </div>
          <div style={styles.relaxRateSection}>
            <span style={styles.label}>Relax Rate: </span>
            <span style={styles.value}>{world.relaxRate.toFixed(2)}</span>
            <input
              type="range"
              min="0.05"
              max="1.0"
              step="0.05"
              value={world.relaxRate}
              onChange={(e) => (world.relaxRate = parseFloat(e.target.value))}
              style={styles.slider}
              title="Relaxation rate for terrain repose (fraction per pass)"
            />
          </div>
          <div style={styles.dayCountSection}>
            <span style={styles.label}>Day: </span>
            <span style={styles.value}>{world.dayCount}</span>
          </div>
          <div style={styles.sunAngleSection}>
            <span style={styles.label}>Sun Angle: </span>
            <span style={styles.value}>
              {((world.sunAngle * 180) / Math.PI).toFixed(0)}°
            </span>
            <input
              type="range"
              min={0}
              max={Math.PI * 2}
              step="0.01"
              value={world.sunAngle}
              onChange={(e) => (world.sunAngle = parseFloat(e.target.value))}
              style={styles.slider}
              title="Sun position angle"
            />
          </div>
          <div style={styles.pauseSection}>
            <button
              onClick={handlePauseClick}
              style={{
                ...styles.button,
                backgroundColor: world.isPaused ? "#28a745" : "#ffc107",
              }}
              title={world.isPaused ? "Resume simulation" : "Pause simulation"}
            >
              {world.isPaused ? "Resume" : "Pause"}
            </button>
          </div>
          <div style={styles.watershedSection}>
            <button
              onClick={handleWatershedToggle}
              style={{
                ...styles.button,
                backgroundColor: world.watershedHighlight
                  ? "#dc3545"
                  : "#6c757d",
              }}
              title={
                world.watershedHighlight
                  ? "Hide watershed highlight"
                  : "Highlight the watershed draining into the area around the mouse"
              }
            >
              {world.watershedHighlight ? "Watershed ON" : "Watershed OFF"}
            </button>
            <span
              style={styles.hint}
              title="Hover the terrain to trace where its water comes from"
            >
              Hover terrain to see its watershed
            </span>
          </div>
        </div>
        {/* Weather pane: always visible, sits outside the main row so it doesn't compete with controls. */}
        <div style={styles.weatherPane}>
          <div style={styles.weatherTitle}>Weather:</div>
          <div style={styles.weatherRow}>
            <span style={styles.label}>Wind X: </span>
            <span style={styles.value}>{wind.wind.x.toFixed(2)}</span>
            <input
              type="range"
              min="-0.4"
              max="0.4"
              step="0.01"
              value={world.cloudWindX}
              onChange={(e) => (world.cloudWindX = parseFloat(e.target.value))}
              style={styles.slider}
              title="Where to aim the wind over the field and the clouds (horizontal) - the wind eases here over the change interval"
            />
          </div>
          <div style={styles.weatherRow}>
            <span style={styles.label}>Wind Y: </span>
            <span style={styles.value}>{wind.wind.y.toFixed(2)}</span>
            <input
              type="range"
              min="-0.4"
              max="0.4"
              step="0.01"
              value={world.cloudWindY}
              onChange={(e) => (world.cloudWindY = parseFloat(e.target.value))}
              style={styles.slider}
              title="Where to aim the wind over the field and the clouds (vertical) - the wind eases here over the change interval"
            />
          </div>
          <div style={styles.weatherRow}>
            <span style={styles.label}>Change interval: </span>
            <span style={styles.value}>
              {world.windChangeInterval.toFixed(1)}s
            </span>
            <input
              type="range"
              min="0.1"
              max="10"
              step="0.1"
              value={world.windChangeInterval}
              onChange={(e) =>
                (world.windChangeInterval = parseFloat(e.target.value))
              }
              style={styles.slider}
              title="How many seconds the wind takes to ease between the wind sliders"
            />
          </div>
          <div style={styles.weatherRow}>
            <span style={styles.label}>Speed: </span>
            <span style={styles.value}>{world.cloudSpeed.toFixed(2)}</span>
            <input
              type="range"
              min="0"
              max="1"
              step="0.01"
              value={world.cloudSpeed}
              onChange={(e) => (world.cloudSpeed = parseFloat(e.target.value))}
              style={styles.slider}
              title="Cloud animation speed"
            />
          </div>
          <div style={styles.weatherRow}>
            <span style={styles.label}>Scale: </span>
            <span style={styles.value}>{world.cloudScale.toFixed(2)}</span>
            <input
              type="range"
              min="0.5"
              max="5"
              step="0.1"
              value={world.cloudScale}
              onChange={(e) => (world.cloudScale = parseFloat(e.target.value))}
              style={styles.slider}
              title="Cloud feature size (lower = smaller clouds)"
            />
          </div>
          <div style={styles.weatherRow}>
            <span style={styles.label}>Density: </span>
            <span style={styles.value}>{world.cloudDensity.toFixed(2)}</span>
            <input
              type="range"
              min="0.2"
              max="1"
              step="0.01"
              value={world.cloudDensity}
              onChange={(e) =>
                (world.cloudDensity = parseFloat(e.target.value))
              }
              style={styles.slider}
              title="Cloud coverage threshold (lower = more clouds)"
            />
          </div>
          <div style={styles.weatherRow}>
            <span style={styles.label}>Color: </span>
            <input
              type="color"
              value={`rgb(${Math.round(world.cloudColorR * 255)}, ${Math.round(world.cloudColorG * 255)}, ${Math.round(world.cloudColorB * 255)})`}
              onChange={(e) => {
                const hex = e.target.value.replace(/^#/, "");
                world.cloudColorR = parseInt(hex.substring(0, 2), 16) / 255;
                world.cloudColorG = parseInt(hex.substring(2, 4), 16) / 255;
                world.cloudColorB = parseInt(hex.substring(4, 6), 16) / 255;
              }}
              style={styles.colorPicker}
              title="Cloud color"
            />
          </div>
        </div>
        {/* Water Quality keeps its own box under the main row. Squeezing it into that single-row panel
            either pushed the trailing buttons off-screen or made the panel wrap into a sheet over the terrain,
            and only this mode reads world.pollutantSpecies, so it stays out of the way otherwise. */}
        {world.visualizationMode === 7 && (
          <div style={styles.pollutantPanel}>
            <div style={styles.pollutantControls}>
              <label htmlFor="pollutant-select" style={styles.materialLabel}>
                Substance:
              </label>
              <select
                id="pollutant-select"
                value={world.pollutantSpecies}
                onChange={handlePollutantChange}
                style={styles.materialDropdown}
                title="Which substance to show, and which one shift-click releases"
              >
                {pollutantSpeciesOptions.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>
            <button
              onClick={handleClearPollutantsClick}
              style={{ ...styles.button, marginTop: "8px" }}
              title="Stop every source. Substance already released keeps flowing."
            >
              Clear sources
            </button>
            <div style={styles.pollutantHint}>
              <strong>To add a source:</strong> pick the substance above, then
              Shift-click the terrain. Nitrogen, oxygen and bacteria arrive as a
              spring that keeps releasing into the film until you clear the
              sources; organic matter instead lands on the ground as one pat,
              which is where animals leave it too. Give a plume a moment to
              arrive downstream. Organic matter feeds bacteria: run water over a
              pat - or pick Bacteria and click upstream of one - and a
              population grows there, spreads with the film, and stays banked in
              the soil after the water has gone.
              <br />
              {compartmentHint}
            </div>
          </div>
        )}
      </div>
      <div style={styles.storageContainer}>
        <div style={styles.storageSection}>
          <button
            onClick={handleSaveClick}
            style={styles.button}
            title="Save current state"
          >
            Save Game
          </button>
          <button
            onClick={handleLoadClick}
            style={styles.button}
            title="Load saved state"
          >
            Load Game
          </button>
          <button
            onClick={handleClearClick}
            style={{ ...styles.button, backgroundColor: "#dc3545" }}
            title="Clear all saved data"
          >
            Clear
          </button>
        </div>
      </div>
    </>
  );
};

GameUI.displayName = "GameUI";

const styles = {
  container: {
    position: "absolute",
    top: 0,
    left: 0,
    width: "100%",
    height: "100%",
    pointerEvents: "none" as const,
  } satisfies React.CSSProperties,
  storageContainer: {
    position: "absolute",
    bottom: "20px",
    left: "20px",
    padding: "16px",
    backgroundColor: "rgba(0, 0, 0, 0.8)",
    borderRadius: "8px",
    color: "#fff",
    pointerEvents: "auto" as const,
  } satisfies React.CSSProperties,
  panel: {
    position: "absolute",
    top: "20px",
    left: "20px",
    padding: "16px",
    backgroundColor: "rgba(0, 0, 0, 0.8)",
    borderRadius: "8px",
    color: "#fff",
    pointerEvents: "auto" as const,
    display: "flex",
    flexDirection: "row",
    alignItems: "center",
    // Every control sits in this one row, so it has to wrap rather than run past the window edge - a narrow
    // viewport would otherwise push the trailing buttons out of reach (and out of playwright's click range).
    flexWrap: "wrap" as const,
    maxWidth: "calc(100vw - 40px)",
    gap: "16px",
  } satisfies React.CSSProperties,
  title: {
    display: "none",
  } satisfies React.CSSProperties,
  subtitle: {
    display: "none",
  } satisfies React.CSSProperties,
  fpsSection: {
    fontFamily: "monospace",
    fontSize: "12px",
  } satisfies React.CSSProperties,
  materialSection: {
    display: "flex",
    alignItems: "center",
    gap: "8px",
  } satisfies React.CSSProperties,
  materialLabel: {
    fontSize: "12px",
    cursor: "pointer",
    whiteSpace: "nowrap",
  } satisfies React.CSSProperties,
  materialDropdown: {
    padding: "4px 8px",
    fontFamily: "monospace",
    fontSize: "12px",
    backgroundColor: "#333",
    color: "#fff",
    border: "1px solid #555",
    borderRadius: "4px",
    cursor: "pointer",
    outline: "none",
  } satisfies React.CSSProperties,
  // Rendered only in Water Quality mode and outside the main row, so it can neither widen that row nor
  // cover terrain the user wants to click on.
  pollutantPanel: {
    position: "absolute",
    top: "96px",
    left: "20px",
    width: "236px",
    padding: "12px",
    borderRadius: "8px",
    backgroundColor: "rgba(0, 0, 0, 0.8)",
    color: "#fff",
    pointerEvents: "auto" as const,
  } satisfies React.CSSProperties,
  pollutantControls: {
    display: "flex",
    alignItems: "center",
    gap: "8px",
  } satisfies React.CSSProperties,
  pollutantHint: {
    fontSize: "11px",
    color: "#aaa",
    marginTop: "8px",
  } satisfies React.CSSProperties,
  erosionSection: {
    display: "flex",
    alignItems: "center",
    gap: "8px",
  } satisfies React.CSSProperties,
  reposeAngleSection: {
    display: "flex",
    alignItems: "center",
    gap: "8px",
  } satisfies React.CSSProperties,
  relaxRateSection: {
    display: "flex",
    alignItems: "center",
    gap: "8px",
  } satisfies React.CSSProperties,
  label: {
    fontSize: "12px",
    whiteSpace: "nowrap",
  } satisfies React.CSSProperties,
  value: {
    fontFamily: "monospace",
    fontSize: "12px",
    fontWeight: "bold",
  } satisfies React.CSSProperties,
  slider: {
    width: "100px",
    cursor: "pointer",
  } satisfies React.CSSProperties,
  dayCountSection: {
    display: "flex",
    alignItems: "center",
    gap: "8px",
  } satisfies React.CSSProperties,
  sunAngleSection: {
    display: "flex",
    alignItems: "center",
    gap: "8px",
  } satisfies React.CSSProperties,
  pauseSection: {
    display: "flex",
    alignItems: "center",
    gap: "8px",
  } satisfies React.CSSProperties,
  watershedSection: {
    display: "flex",
    flexDirection: "column" as const,
    gap: "4px",
  } satisfies React.CSSProperties,
  hint: {
    fontSize: "11px",
    color: "#aaa",
    whiteSpace: "nowrap",
  } satisfies React.CSSProperties,
  weatherPane: {
    position: "absolute",
    top: "96px",
    left: "20px",
    width: "236px",
    padding: "12px",
    borderRadius: "8px",
    backgroundColor: "rgba(0, 0, 0, 0.8)",
    color: "#fff",
    pointerEvents: "auto" as const,
  } satisfies React.CSSProperties,
  weatherTitle: {
    fontSize: "13px",
    fontWeight: "bold",
    color: "#87ceeb",
    whiteSpace: "nowrap",
    marginBottom: "4px",
  } satisfies React.CSSProperties,
  weatherRow: {
    display: "flex",
    alignItems: "center",
    gap: "8px",
  } satisfies React.CSSProperties,
  colorPicker: {
    width: "32px",
    height: "20px",
    border: "1px solid #555",
    borderRadius: "4px",
    cursor: "pointer",
    backgroundColor: "transparent",
    padding: "0",
  } satisfies React.CSSProperties,
  storageSection: {
    display: "flex",
    alignItems: "center",
    gap: "8px",
  } satisfies React.CSSProperties,
  button: {
    padding: "8px 16px",
    fontFamily: "monospace",
    fontSize: "12px",
    backgroundColor: "#007bff",
    color: "#fff",
    border: "none",
    borderRadius: "4px",
    cursor: "pointer",
    transition: "background-color 0.2s",
  } satisfies React.CSSProperties,
};
