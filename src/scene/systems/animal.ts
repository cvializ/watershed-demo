import type { OrganicDeposit } from "@/gpu/waterFlowSimulation/variables/createGpuTerrainQuality";
import type { SceneSystem } from "@/scene/types";

import {
  Animal,
  AnimalBehaviour,
  Position,
  Velocity,
} from "@/components/components";
import type { GameWorldContext } from "@/context";
import { ANIMAL_RADIUS } from "@/scene/resources/meshes/animal";
import { getTerrainHeightAt } from "@/scene/resources/meshes/terrainHeightSampler";
import { getOrganicMatterDepositor } from "@/scene/resources/organicMatterDeposition";
import { getSurfaceMaterialTexture } from "@/scene/resources/surfaceMaterialTexture";
import { TERRAIN_HALF_SIZE, TERRAIN_SIZE } from "@/terrain/constants";
import { getQuery } from "@/utils/queryCache";
import { randomDepositIntervalSeconds } from "@/world/factories/animal";

const ANIMAL_TERMS = [Animal, Position, Velocity, AnimalBehaviour];

/**
 * Unit-circle directions for `count` evenly spaced angles, precomputed once so
 * the per-animal, per-frame grazing and gradient loops avoid repeated trig.
 * The loops used to build the same angles inline from `Math.PI` steps.
 */
const directionTable = (count: number) =>
  Array.from({ length: count }, (_unused, index) => {
    const angle = (index / count) * Math.PI * 2;
    return { cos: Math.cos(angle), sin: Math.sin(angle) };
  });

// Outer ring: the 8 grazing directions, reused for the gradient's outer probes.
const OUTER_DIRECTIONS = directionTable(8);
// Inner ring: the 4 directions the gradient probes around each outer point.
const INNER_DIRECTIONS = directionTable(4);

// How long one pat keeps releasing. Short against the interval above so the ground receives dots rather than a smear
// of everywhere an animal stood, and long enough to survive a frame or two of a slow machine.
const DEPOSIT_WINDOW_SECONDS = 0.4;

// The deposit's soft disc, in world units: about ten texels across on a 512 grid over a 12 unit terrain, which reads
// as a pat rather than as a haze.
const DEPOSIT_RADIUS = 0.25;

// Mass released per pass at 60 fps (the shader scales it by dtScale), the same units a pollutant source's amount uses.
// A full pat therefore reaches about 0.08 * 60 * 0.4 ~= 1.9 of mass per unit area at the centre of its disc, and half
// that averaged across the disc - tuned so a fresh pat reads in the Water Quality view within a second of it landing,
// against the visualiser's half-saturation mass of 0.35. Not calibrated to anything.
const DEPOSIT_AMOUNT_PER_PASS = 0.08;

/**
 * Declare one pass's worth of organic matter on the ground, if a simulation is running to receive it.
 *
 * Deposits are per-pass declarations that compute() consumes and clears (see
 * `createGpuTerrainQuality.addOrganicDeposit`), which is why an animal declares every frame of its pat window instead
 * of registering an emitter once. Without a depositor there is nowhere to put the mass, so nothing happens.
 */
const dropOrganicMatter = (
  world: GameWorldContext,
  deposit: OrganicDeposit,
): void => {
  const depositOrganicMatter = getOrganicMatterDepositor(world);
  if (depositOrganicMatter) {
    depositOrganicMatter(deposit);
  }
};

/**
 * Animal system - makes animals move toward grass, eat it, and leave organic matter behind.
 *
 * Uses a biased random walk navigation: animals wander with periodic direction changes,
 * but are pulled toward areas with grass. This prevents getting stuck while still
 * allowing them to find and graze on grass patches.
 *
 * What they drop is deposited into the ground's substance field rather than painted onto the surface material, so it
 * behaves like a substance: it waits on dry land, washes into whatever water covers the cell, and weather away in
 * place. See `createGpuTerrainQuality` for where that mass goes and how it leaves.
 *
 * Navigation advances on game time (`dt`) only, and the whole system is skipped
 * while the game is paused, so animals hold their position and stop eating until
 * play resumes.
 */
export const animalSystem: SceneSystem = (world, _scene, dt): void => {
  // Skip updates when game is paused
  if (world.isPaused) {
    return;
  }

  // Grazing reads and paints the terrain texture owned by the water simulation
  const surfaceMaterialTexture = getSurfaceMaterialTexture(world);
  if (!surfaceMaterialTexture) {
    return;
  }

  // Get all animal entities with Position, Velocity, and behaviour state
  const animals$ = getQuery(world, ANIMAL_TERMS).dense;

  if (animals$.length === 0) {
    return;
  }

  // Movement parameters - simplified navigation
  const movementSpeed = 0.5; // World units per second
  const grazingRadius = 0.5; // World units - eating radius
  const grassDetectionRadius = 8.0; // How far animals can detect grass
  const wanderSpeed = 0.35; // Speed when wandering
  const directionChangeInterval = 4.0; // Seconds between random direction changes
  const grassBiasStrength = 0.3; // How strongly animals are pulled toward grass (0-1)

  // Terrain and texture coordinates use the shared TERRAIN_SIZE / TERRAIN_HALF_SIZE
  // constants (see src/terrain/constants.ts).

  for (const entity$ of animals$) {
    const x = Position.x[entity$];
    const z = Position.z[entity$];

    // Behaviour state lives on the entity, so a loaded world resumes each
    // animal's wander and deposit cadence. Read it into locals and write it
    // back once at the end of the step.
    let wanderAngle = AnimalBehaviour.wanderAngle[entity$];
    let secondsSinceDirectionChange =
      AnimalBehaviour.secondsSinceDirectionChange[entity$];
    let secondsSinceDeposit = AnimalBehaviour.secondsSinceDeposit[entity$];
    let depositIntervalSeconds =
      AnimalBehaviour.depositIntervalSeconds[entity$];
    let depositWindowSeconds = AnimalBehaviour.depositWindowSeconds[entity$];

    // Step 1: Check if there's grass nearby (within grazing radius)
    let hasGrassNearby = false;
    for (const { cos: cosAngle, sin: sinAngle } of OUTER_DIRECTIONS) {
      const checkX = x + cosAngle * grazingRadius;
      const checkZ = z + sinAngle * grazingRadius;
      if (
        checkX >= -TERRAIN_HALF_SIZE &&
        checkX <= TERRAIN_HALF_SIZE &&
        checkZ >= -TERRAIN_HALF_SIZE &&
        checkZ <= TERRAIN_HALF_SIZE
      ) {
        const texX = checkX + TERRAIN_HALF_SIZE;
        const texZ = checkZ + TERRAIN_HALF_SIZE;
        if (
          surfaceMaterialTexture.getMaterialAtPosition(texX, texZ) === "grass"
        ) {
          hasGrassNearby = true;
          break;
        }
      }
    }

    // Step 2: Calculate grass gradient (direction toward most grass)
    let grassDirectionX = 0;
    let grassDirectionZ = 0;

    if (!hasGrassNearby) {
      // Sample grass in multiple directions at detection radius
      for (const { cos: cosAngle, sin: sinAngle } of OUTER_DIRECTIONS) {
        const checkX = x + cosAngle * grassDetectionRadius;
        const checkZ = z + sinAngle * grassDetectionRadius;

        if (
          checkX >= -TERRAIN_HALF_SIZE &&
          checkX <= TERRAIN_HALF_SIZE &&
          checkZ >= -TERRAIN_HALF_SIZE &&
          checkZ <= TERRAIN_HALF_SIZE
        ) {
          // Count grass in a small area around this point
          let grassCount = 0;
          for (const { cos: cosInner, sin: sinInner } of INNER_DIRECTIONS) {
            const innerX = checkX + cosInner * 1.0;
            const innerZ = checkZ + sinInner * 1.0;
            if (
              innerX >= -TERRAIN_HALF_SIZE &&
              innerX <= TERRAIN_HALF_SIZE &&
              innerZ >= -TERRAIN_HALF_SIZE &&
              innerZ <= TERRAIN_HALF_SIZE
            ) {
              const innerTexX = innerX + TERRAIN_HALF_SIZE;
              const innerTexZ = innerZ + TERRAIN_HALF_SIZE;
              if (
                surfaceMaterialTexture.getMaterialAtPosition(
                  innerTexX,
                  innerTexZ,
                ) === "grass"
              ) {
                grassCount++;
              }
            }
          }

          // Add to gradient weighted by grass count
          grassDirectionX += cosAngle * grassCount;
          grassDirectionZ += sinAngle * grassCount;
        }
      }
    }

    // Step 3: Update wander direction periodically, on accumulated game time
    secondsSinceDirectionChange += dt;
    if (secondsSinceDirectionChange >= directionChangeInterval) {
      // Change to a new random direction
      wanderAngle = Math.random() * Math.PI * 2;
      secondsSinceDirectionChange -= directionChangeInterval;
    }

    // Step 4: Calculate final velocity - blend wander direction with grass gradient
    const wanderDirX = Math.cos(wanderAngle);
    const wanderDirZ = Math.sin(wanderAngle);

    // Normalize grass direction if it has magnitude
    const grassMagnitude = Math.sqrt(
      grassDirectionX ** 2 + grassDirectionZ ** 2,
    );
    let finalDirX = wanderDirX;
    let finalDirZ = wanderDirZ;

    if (grassMagnitude > 0) {
      const grassDirX = grassDirectionX / grassMagnitude;
      const grassDirZ = grassDirectionZ / grassMagnitude;

      // Blend: wander direction + biased pull toward grass
      finalDirX =
        wanderDirX * (1 - grassBiasStrength) + grassDirX * grassBiasStrength;
      finalDirZ =
        wanderDirZ * (1 - grassBiasStrength) + grassDirZ * grassBiasStrength;

      // Normalize the result
      const finalMagnitude = Math.sqrt(finalDirX ** 2 + finalDirZ ** 2);
      if (finalMagnitude > 0) {
        finalDirX /= finalMagnitude;
        finalDirZ /= finalMagnitude;
      }
    }

    // Apply speed based on whether we have grass nearby or not
    const currentSpeed = hasGrassNearby ? movementSpeed * 0.3 : wanderSpeed;
    Velocity.x[entity$] = finalDirX * currentSpeed;
    Velocity.z[entity$] = finalDirZ * currentSpeed;

    // Step 5: Apply velocity to position (with dt for frame-rate independence)
    Position.x[entity$] += Velocity.x[entity$] * dt;
    Position.z[entity$] += Velocity.z[entity$] * dt;

    // Keep animals within terrain bounds (-TERRAIN_HALF_SIZE to +TERRAIN_HALF_SIZE)
    Position.x[entity$] = Math.max(
      -TERRAIN_HALF_SIZE,
      Math.min(TERRAIN_HALF_SIZE, Position.x[entity$]),
    );
    Position.z[entity$] = Math.max(
      -TERRAIN_HALF_SIZE,
      Math.min(TERRAIN_HALF_SIZE, Position.z[entity$]),
    );

    // Step 5.5: Seat the animal on the terrain surface.
    // Position the sphere's center one radius above the ground so it sits on
    // top of the terrain and stays fully visible above it, regardless of the
    // local slope/height.
    const terrainHeight = getTerrainHeightAt(
      Position.x[entity$],
      Position.z[entity$],
    );
    if (terrainHeight !== null) {
      Position.y[entity$] = terrainHeight + ANIMAL_RADIUS;
    }

    // Step 6: Convert world coordinates to texture coordinates (0 to TERRAIN_SIZE)
    const textureX = Position.x[entity$] + TERRAIN_HALF_SIZE;
    const textureZ = Position.z[entity$] + TERRAIN_HALF_SIZE;

    // Step 7: Check and convert grass to bare dirt within grazing radius.
    // One centered brushstroke keeps the patch aligned with where the animal
    // stands; the previous per-offset loop re-derived "world" coordinates
    // that drifted off center, which was invisible on a 12-unit world but
    // lands outside the shrunk brush radius on a 40-unit one.
    const textureXClamped = Math.max(0, Math.min(TERRAIN_SIZE, textureX));
    const textureZClamped = Math.max(0, Math.min(TERRAIN_SIZE, textureZ));

    if (
      surfaceMaterialTexture.getMaterialAtPosition(
        textureXClamped,
        textureZClamped,
      ) === "grass"
    ) {
      // Convert grass to bare dirt under the whole grazing patch.
      surfaceMaterialTexture.paint(
        textureXClamped,
        textureZClamped,
        "bareDirt",
        grazingRadius,
      );
    }

    // Step 8: Drop organic matter where it stands, on the same game-time cadence as navigation - a paused world does
    // not quietly fertilise its pastures any more than it quietly grazes them.
    secondsSinceDeposit += dt;
    if (secondsSinceDeposit >= depositIntervalSeconds) {
      secondsSinceDeposit -= depositIntervalSeconds;
      depositWindowSeconds = DEPOSIT_WINDOW_SECONDS;
      depositIntervalSeconds = randomDepositIntervalSeconds();
    }

    if (depositWindowSeconds > 0) {
      depositWindowSeconds -= dt;
      dropOrganicMatter(world, {
        // Terrain-local coordinates, exactly as the grazing above reads them: world space shifted by half the terrain
        // size, which is also how water and pollutant sources are placed.
        x: textureX,
        y: textureZ,
        radius: DEPOSIT_RADIUS,
        amount: DEPOSIT_AMOUNT_PER_PASS,
      });
    }

    // Write the updated cadence back to the component.
    AnimalBehaviour.wanderAngle[entity$] = wanderAngle;
    AnimalBehaviour.secondsSinceDirectionChange[entity$] =
      secondsSinceDirectionChange;
    AnimalBehaviour.secondsSinceDeposit[entity$] = secondsSinceDeposit;
    AnimalBehaviour.depositIntervalSeconds[entity$] = depositIntervalSeconds;
    AnimalBehaviour.depositWindowSeconds[entity$] = depositWindowSeconds;
  }
};
