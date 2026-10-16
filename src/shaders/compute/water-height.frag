#include <common>

uniform sampler2D terrainHeightmap;
uniform sampler2D surfaceMaterialMap; // Surface material texture
uniform sampler2D cloudShadowMap; // Cloud shadow texture from cloud shadow computation variable
uniform sampler2D waterSourcesMap; // Water sources texture from water sources computation variable
uniform sampler2D terrainEditMap; // User-painted height offset, added on top of every terrain sample
uniform float uTerrainSize;
uniform float simulationSpeed;
uniform float baseDrainageRate;
uniform float uTime;

// Direction vectors for 8 neighbors (dx, dy)
// 0: N, 1: NE, 2: E, 3: SE, 4: S, 5: SW, 6: W, 7: NW
const vec2 directions[8] = vec2[](
    vec2(0.0, 1.0),    // North
    vec2(1.0, 1.0),    // Northeast
    vec2(1.0, 0.0),    // East
    vec2(1.0, -1.0),   // Southeast
    vec2(0.0, -1.0),   // South
    vec2(-1.0, -1.0),  // Southwest
    vec2(-1.0, 0.0),   // West
    vec2(-1.0, 1.0)    // Northwest
);

// Material types (ids from MATERIAL_TYPE_IDS in src/scene/resources/textures/surfaceMaterial.ts)
const float MATERIAL_BARE_DIRT = 0.0;
const float MATERIAL_GRASS = 1.0;
const float MATERIAL_ROCKS = 2.0;
const float MATERIAL_CULTIVATED = 3.0;
const float MATERIAL_FALLOW = 4.0;
const float MATERIAL_FOREST = 5.0;
const float MATERIAL_MARSH = 6.0;

// Material infiltration rates (how quickly water soaks into ground)
// Higher = more absorption, less surface flow
const float INFILTRATION_BARE_DIRT = 0.5;
const float INFILTRATION_GRASS = 0.8;
const float INFILTRATION_ROCKS = 0.2;
// Both farmed materials soak a little better than bare dirt and a good deal worse than a sward: a turned seedbed
// takes water faster than compacted ground does, and neither holds it like rooted grass.
const float INFILTRATION_CULTIVATED = 0.65;
const float INFILTRATION_FALLOW = 0.55;
// Woodland soaks better than anything else in the table: an undisturbed floor with a litter layer on top and
// root channels and burrows through it, so a storm soaks down instead of running off. Rock stays the outlier
// at the other end, and forest never reaches it - a bare, sealed surface is what sheds water.
const float INFILTRATION_FOREST = 0.9;
// A fen beats even woodland: an uncompact ed peat and rhizome mat, honeycombed with root channels and burrows,
// and never once turned over. It stays wet all the same - the catchment above it and the seepage under it deliver
// water faster than even this can pass it, which is why the thirstiest surface in the table is also the one most
// likely to be standing in water.
const float INFILTRATION_MARSH = 0.95;

// Get infiltration rate based on material
float getInfiltrationRate(vec2 uv) {
    vec4 materialData = texture2D(surfaceMaterialMap, uv);
    float materialType = materialData.r;
    
    if (materialType < 0.5) {
        return INFILTRATION_BARE_DIRT;
    } else if (materialType < 1.5) {
        return INFILTRATION_GRASS;
    } else if (materialType < 2.5) {
        return INFILTRATION_ROCKS;
    } else if (materialType < 3.5) {
        return INFILTRATION_CULTIVATED;
    } else if (materialType < 4.5) {
        return INFILTRATION_FALLOW;
    } else if (materialType < 5.5) {
        return INFILTRATION_FOREST;
    } else {
        return INFILTRATION_MARSH;
    }
}

// Apply material-based adjustment to drainage
float applyMaterialDrainage(float rawDrainage, float infiltrationRate) {
    // Material affects how quickly water drains/evaporates
    // Higher infiltration = faster drainage (water soaks in)
    return rawDrainage * (0.5 + infiltrationRate);
}

void main() {
    vec2 cellSize = 1.0 / resolution.xy;
    vec2 uv = gl_FragCoord.xy * cellSize;

    // Read current water height from previous frame
    float currentWaterHeight = texture2D(waterHeight, uv).r;

    // Sample cloud shadow intensity from the pre-computed texture
    float cloudShadow = texture2D(cloudShadowMap, uv).r;
    
    // Sample water sources from the pre-computed texture
    float waterSource = texture2D(waterSourcesMap, uv).r;
    
    // Convert UV to world coordinates
    float worldX = uv.x * uTerrainSize;
    float worldY = (1.0 - uv.y) * uTerrainSize; // Flip Y for terrain coords
    
    // Add water based on cloud shadow (slow deposition)
    float cloudDeposition = 0.0;
    if (cloudShadow > 0.001) {
        // Small amount of water added per frame where cloud shadows fall
        // This simulates condensation from cooling air under clouds
        cloudDeposition = cloudShadow * 0.005; // Deposition rate
    }

    // Add water sources from the pre-computed texture (already computed on GPU)
    float sourceAmount = waterSource;

    // Add all water sources to current height
    float newWaterHeight = currentWaterHeight + cloudDeposition + sourceAmount;

    // Read terrain height at this cell (painted edits add on top of the computed bed)
    float terrainHeight = texture2D(terrainHeightmap, uv).r + texture2D(terrainEditMap, uv).r;
    float centerTotalHeight = terrainHeight + newWaterHeight;

    // Find the lowest neighbor (downslope) among all 8 neighbors
    float lowestTotal = centerTotalHeight;
    int flowDirIndex = -1; // -1 means no outflow (flat or no lower neighbor)

    for (int i = 0; i < 8; i++) {
        vec2 offset = directions[i] * cellSize;
        
        // Check if neighbor is within bounds
        vec2 neighborUV = uv + offset;
        
        // Only check if within valid UV range (0 to 1)
        if (neighborUV.x >= 0.0 && neighborUV.x <= 1.0 &&
            neighborUV.y >= 0.0 && neighborUV.y <= 1.0) {
            
            float neighborTerrainHeight = texture2D(terrainHeightmap, neighborUV).r + texture2D(terrainEditMap, neighborUV).r;
            float neighborWaterHeight = texture2D(waterHeight, neighborUV).r;
            float neighborTotalHeight = neighborTerrainHeight + neighborWaterHeight;
            
            if (neighborTotalHeight < lowestTotal) {
                lowestTotal = neighborTotalHeight;
                flowDirIndex = i;
            }
        }
    }

    // Calculate outflow to downslope neighbor
    float slope = centerTotalHeight - lowestTotal;
    float outflow = 0.0;
    
    if (slope > 0.001 && flowDirIndex != -1) {
        // Outflow is proportional to water height and slope
        // Using a simple linear relationship for stability
        outflow = newWaterHeight * simulationSpeed;
        
        // Cap outflow to prevent negative water
        if (outflow > newWaterHeight) {
            outflow = newWaterHeight;
        }
    }

    // Calculate inflow from neighbors that flow INTO this cell
    float inflow = 0.0;
    
    // Check all 8 neighbors to see if they flow to this cell
    for (int i = 0; i < 8; i++) {
        // The neighbor at direction i flows to us if its downslope direction is opposite of i
        // Opposite directions: N(0)<->S(4), NE(1)<->SW(5), E(2)<->W(6), SE(3)<->NW(7)
        int oppositeDir;
        if (i < 4) {
            oppositeDir = i + 4;
        } else {
            oppositeDir = i - 4;
        }
        
        vec2 offset = directions[i] * cellSize;
        vec2 neighborUV = uv + offset;
        
        // Only check if within valid UV range
        if (neighborUV.x >= 0.0 && neighborUV.x <= 1.0 &&
            neighborUV.y >= 0.0 && neighborUV.y <= 1.0) {
            
            // Get the neighbor's total height
            float neighborTerrainHeight = texture2D(terrainHeightmap, neighborUV).r + texture2D(terrainEditMap, neighborUV).r;
            float neighborWaterHeight = texture2D(waterHeight, neighborUV).r;
            float neighborTotalHeight = neighborTerrainHeight + neighborWaterHeight;
            
            // Find the neighbor's downslope direction
            float neighborLowestTotal = neighborTotalHeight;
            int neighborFlowDirIndex = -1;
            
            for (int j = 0; j < 8; j++) {
                vec2 neighborOffset = directions[j] * cellSize;
                vec2 neighborOfNeighborUV = neighborUV + neighborOffset;
                
                if (neighborOfNeighborUV.x >= 0.0 && neighborOfNeighborUV.x <= 1.0 &&
                    neighborOfNeighborUV.y >= 0.0 && neighborOfNeighborUV.y <= 1.0) {
                    
                    float n2TerrainHeight = texture2D(terrainHeightmap, neighborOfNeighborUV).r + texture2D(terrainEditMap, neighborOfNeighborUV).r;
                    float n2WaterHeight = texture2D(waterHeight, neighborOfNeighborUV).r;
                    float n2TotalHeight = n2TerrainHeight + n2WaterHeight;
                    
                    if (n2TotalHeight < neighborLowestTotal) {
                        neighborLowestTotal = n2TotalHeight;
                        neighborFlowDirIndex = j;
                    }
                }
            }
            
            // If neighbor's downslope direction matches the opposite of our direction,
            // then this neighbor flows to us
            if (neighborFlowDirIndex == oppositeDir && neighborLowestTotal < neighborTotalHeight) {
                // Calculate how much this neighbor flows out
                float neighborSlope = neighborTotalHeight - neighborLowestTotal;
                if (neighborSlope > 0.001) {
                    float neighborOutflow = neighborWaterHeight * simulationSpeed;
                    if (neighborOutflow > neighborWaterHeight) {
                        neighborOutflow = neighborWaterHeight;
                    }
                    inflow += neighborOutflow;
                }
            }
        }
    }

    // Final water height = (current - outflow) + inflow
    float finalWaterHeight = newWaterHeight - outflow + inflow;
    
    // Get material infiltration rate
    float infiltrationRate = getInfiltrationRate(uv);
    
    // Drain water that has accumulated (simulate evaporation/runoff)
    // Material affects drainage rate
    float rawDrainage = finalWaterHeight * baseDrainageRate;
    float drainage = applyMaterialDrainage(rawDrainage, infiltrationRate);
    finalWaterHeight -= drainage;
    
    // Clamp to non-negative
    finalWaterHeight = max(0.0, finalWaterHeight);

    gl_FragColor = vec4(finalWaterHeight, 0.0, 0.0, 1.0);
}