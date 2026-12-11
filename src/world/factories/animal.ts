import { addComponent, addEntity, type World } from "bitecs";

import {
  Animal,
  AnimalBehaviour,
  MeshRef,
  Position,
  Renderable,
  Velocity,
} from "@/components/components";
import { MeshEnum } from "@/scene/resources/mesh";

// Animals do not drop in unison: the interval between pats is drawn per animal
// and redrawn after every pat. Kept beside the factory that seeds a fresh
// animal's cadence, so the factory and the animal system agree on it.
const MIN_DEPOSIT_INTERVAL_SECONDS = 7;
const MAX_DEPOSIT_INTERVAL_SECONDS = 15;

export const randomDepositIntervalSeconds = (): number =>
  MIN_DEPOSIT_INTERVAL_SECONDS +
  Math.random() * (MAX_DEPOSIT_INTERVAL_SECONDS - MIN_DEPOSIT_INTERVAL_SECONDS);

/**
 * Creates an animal entity in the world.
 * Animals have a mesh reference, position, and are renderable.
 *
 * @param world - The ECS world
 * @param x - X position in world space
 * @param y - Y position in world space
 * @param z - Z position in world space
 * @returns The entity ID of the created animal
 */
export const createAnimal = (
  world: World,
  x: number,
  y: number,
  z: number,
): number => {
  const entity$ = addEntity(world);

  // Add Animal tag component
  addComponent(world, entity$, Animal);

  // Add Position component
  addComponent(world, entity$, Position);
  Position.x[entity$] = x;
  Position.y[entity$] = y;
  Position.z[entity$] = z;

  // Add Velocity component (initially zero)
  addComponent(world, entity$, Velocity);
  Velocity.x[entity$] = 0;
  Velocity.y[entity$] = 0;
  Velocity.z[entity$] = 0;

  // Add behaviour state, seeded with the same randomness the old lazily-created
  // module state used, so a fresh herd still wanders and drops out of unison.
  addComponent(world, entity$, AnimalBehaviour);
  AnimalBehaviour.wanderAngle[entity$] = Math.random() * Math.PI * 2;
  AnimalBehaviour.secondsSinceDirectionChange[entity$] = 0;
  // Seed the offset against the interval actually stored, so a fresh animal's
  // first pat always starts part-way through its own interval, never past it.
  const depositIntervalSeconds = randomDepositIntervalSeconds();
  AnimalBehaviour.secondsSinceDeposit[entity$] =
    Math.random() * depositIntervalSeconds;
  AnimalBehaviour.depositIntervalSeconds[entity$] = depositIntervalSeconds;
  AnimalBehaviour.depositWindowSeconds[entity$] = 0;

  // Add MeshRef component (using a simple sphere mesh for the animal)
  addComponent(world, entity$, MeshRef);
  MeshRef.ref[entity$] = MeshEnum.Animal;

  // Add Renderable component to make it visible
  addComponent(world, entity$, Renderable);

  return entity$;
};
