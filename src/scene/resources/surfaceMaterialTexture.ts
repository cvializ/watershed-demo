import type { GameWorldContext } from "@/context";
import { getGameResources } from "@/resources";
import type { SurfaceMaterialTexture } from "@/scene/resources/textures/surfaceMaterial";

/**
 * Holder for the surface material manager that owns the terrain painting texture.
 *
 * The water simulation creates it (it needs the same texture as its own GPU
 * inputs), and everything that reads or grazes the terrain looks it up on the
 * world's resources, so scene code does not have to reach into renderer init.
 * Mirrors how the raw THREE texture is published through
 * TextureEnum.SurfaceMaterialMap.
 */
export const setSurfaceMaterialTexture = (
  world: GameWorldContext,
  texture: SurfaceMaterialTexture,
): void => {
  getGameResources(world).surfaceMaterialTexture = texture;
};

export const getSurfaceMaterialTexture = (
  world: GameWorldContext,
): SurfaceMaterialTexture | null => getGameResources(world).surfaceMaterialTexture;
