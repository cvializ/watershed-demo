import type { GameWorldContext } from "@/context";

import { createGameClock, type GameClock } from "@/core/GameClock";
import { getGameResources } from "@/resources";

export type LoopFunction = (t: number, dt: number) => void;

/**
 * Get the world's game clock, or null before the loop is created. Useful for
 * save/load operations that need to serialize game time.
 */
export const getGameClock = (world: GameWorldContext): GameClock | null =>
  getGameResources(world).gameClock;

/**
 * Create an animation loop that uses a serializable game clock.
 *
 * The clock gameTime is the "logical now" that can be saved with game state.
 * The raw time from requestAnimationFrame drives delta computation.
 *
 * @param world - The game context (an ECS world) that owns the clock
 * @param cb - Callback receiving (gameTime, deltaTime) in seconds
 * @returns Object with loop control methods and clock reference
 */
export const createLoopResource = (
  world: GameWorldContext,
  cb: LoopFunction,
) => {
  // Create the clock once per world and keep it on that world's resources, so
  // save/load reads the same instance the loop ticks.
  const resources = getGameResources(world);
  if (!resources.gameClock) {
    resources.gameClock = createGameClock(world);
  }

  const gameClock = resources.gameClock;

  // --- Animation Loop ---
  const animate: FrameRequestCallback = (rawTimeMs) => {
    // Update clock with raw performance time (milliseconds)
    gameClock.update(rawTimeMs);

    // Pass serializable gameTime and computed deltaTime to callback
    cb(gameClock.getTime(), gameClock.getDelta());

    requestAnimationFrame(animate);
  };

  // Start the loop
  requestAnimationFrame(animate);

  return {
    tick: () => cb(gameClock.getTime(), gameClock.getDelta()),
    clock: gameClock,
    stop: () => {}, // Placeholder - loop continues until component unmounts
  };
};
