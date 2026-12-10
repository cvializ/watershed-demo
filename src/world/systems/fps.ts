import type { WorldSystem } from "@/world/types";

export const fpsSystem: WorldSystem = (world) => {
  world.frameCount++;

  // Update FPS every 500ms for smoother readings
  if (world.gameTime - world.fpsUpdateTime >= 0.5) {
    world.fps = world.frameCount / (world.gameTime - world.fpsUpdateTime);
    world.frameCount = 0;
    world.fpsUpdateTime = world.gameTime;
  }
};
