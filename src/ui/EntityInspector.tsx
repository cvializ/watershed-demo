import { hasComponent } from "bitecs";

import type { GameWorldContext } from "@/context";

import {
  Animal,
  Camera,
  MaterialRef,
  MeshRef,
  Name,
  ObjectRef,
  Position,
  Selected,
  Terrain,
  Velocity,
} from "@/components/components";
import { getQuery } from "@/utils/queryCache";

type EntityInspectorProps = {
  world: GameWorldContext;
};

// The `Selected` tag is the single source of truth for which entity is
// inspected, so the pane derives the id from the query instead of a context
// field that could drift out of sync.
const SELECTED_TERMS = [Selected];

/**
 * Display label for an inspected entity.
 *
 * `Name` is only carried by entities whose label is user-set (viewpoints), so
 * fall back to the entity's kind tag, then to its raw id.
 */
const describeEntity = (world: GameWorldContext, entity$: number): string => {
  if (hasComponent(world, entity$, Name)) {
    return Name.value[entity$];
  }
  if (hasComponent(world, entity$, Terrain)) {
    return "Terrain";
  }
  if (hasComponent(world, entity$, Animal)) {
    return "Animal";
  }
  if (hasComponent(world, entity$, Camera)) {
    return "Camera";
  }
  return `Entity ${entity$}`;
};

/**
 * Properties pane for the right-clicked entity.
 *
 * Only rendered while an entity carries `Selected` (read back off the tag's
 * query). Shows whatever components that entity actually has; unknown entity
 * ids or deselection hide the pane.
 */
export const EntityInspector = ({ world }: EntityInspectorProps) => {
  const entity$ = getQuery(world, SELECTED_TERMS).dense[0] ?? -1;

  // A stale id (or none) shows nothing, so the pane reflects actual selection.
  if (entity$ < 0 || !hasComponent(world, entity$, Selected)) {
    return null;
  }

  const row = (label: string, value: string) => (
    <div style={styles.row} key={label}>
      <span style={styles.label}>{label}</span>
      <span style={styles.value}>{value}</span>
    </div>
  );

  return (
    <div style={styles.container}>
      <div style={styles.header}>{describeEntity(world, entity$)}</div>

      {hasComponent(world, entity$, Position) &&
        row(
          "Position",
          `${Position.x[entity$].toFixed(2)}, ${Position.y[entity$].toFixed(
            2,
          )}, ${Position.z[entity$].toFixed(2)}`,
        )}

      {hasComponent(world, entity$, Velocity) &&
        row(
          "Velocity",
          `${Velocity.x[entity$].toFixed(2)}, ${Velocity.y[entity$].toFixed(
            2,
          )}, ${Velocity.z[entity$].toFixed(2)}`,
        )}

      {hasComponent(world, entity$, MeshRef) &&
        row("Mesh", MeshRef.ref[entity$])}

      {hasComponent(world, entity$, MaterialRef) &&
        row("Material", MaterialRef.ref[entity$])}

      {hasComponent(world, entity$, ObjectRef) &&
        row("Object", ObjectRef.ref[entity$])}

      {hasComponent(world, entity$, Terrain) && row("Kind", "Terrain")}
      {hasComponent(world, entity$, Animal) && row("Kind", "Animal")}
      {hasComponent(world, entity$, Camera) && row("Kind", "Camera")}
    </div>
  );
};

EntityInspector.displayName = "EntityInspector";

const styles = {
  container: {
    position: "absolute",
    top: "50%",
    right: "20px",
    transform: "translateY(-50%)",
    minWidth: "220px",
    padding: "12px 16px",
    backgroundColor: "rgba(0, 0, 0, 0.85)",
    borderRadius: "8px",
    color: "#fff",
    pointerEvents: "auto" as const,
  } satisfies React.CSSProperties,
  header: {
    fontFamily: "monospace",
    fontWeight: "bold",
    fontSize: "14px",
    marginBottom: "8px",
    borderBottom: "1px solid #444",
    paddingBottom: "6px",
  } satisfies React.CSSProperties,
  row: {
    display: "flex",
    justifyContent: "space-between",
    gap: "16px",
    fontSize: "12px",
    padding: "2px 0",
  } satisfies React.CSSProperties,
  label: {
    color: "#aaa",
  } satisfies React.CSSProperties,
  value: {
    fontFamily: "monospace",
  } satisfies React.CSSProperties,
};
