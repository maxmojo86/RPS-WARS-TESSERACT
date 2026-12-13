import { FACTIONS, FACTION_META, TUNING, type FactionId } from './tuning';
import type { AthleteRole, HexEdge } from './types';

export interface Vec2 {
  x: number;
  z: number;
}

/**
 * Flat-top regular hexagon in XZ plane.
 * Vertices are at angles: -120°, -60°, 0°, 60°, 120°, 180°.
 * Edge 0 connects vertex 0 (-120°) to vertex 1 (-60°) -> top edge (outward normal 0, -1) -> Scissors Goal.
 * Edge 1 connects vertex 1 (-60°) to vertex 2 (0°)    -> top-right wall.
 * Edge 2 connects vertex 2 (0°) to vertex 3 (60°)     -> bottom-right edge -> Paper Goal.
 * Edge 3 connects vertex 3 (60°) to vertex 4 (120°)   -> bottom wall (clear foreground for broadcast cam).
 * Edge 4 connects vertex 4 (120°) to vertex 5 (180°)  -> bottom-left edge -> Rock Goal.
 * Edge 5 connects vertex 5 (180°) to vertex 0 (-120°) -> top-left wall.
 */
export const HEX_VERTICES: Vec2[] = (() => {
  const verts: Vec2[] = [];
  for (let i = 0; i < 6; i++) {
    const angleDeg = -120 + i * 60;
    const rad = (angleDeg * Math.PI) / 180;
    verts.push({
      x: Math.cos(rad) * TUNING.HEX_RADIUS,
      z: Math.sin(rad) * TUNING.HEX_RADIUS,
    });
  }
  return verts;
})();

const EDGE_GOAL_MAP: Record<number, FactionId | null> = {
  0: 'scissors',
  1: null,
  2: 'paper',
  3: null,
  4: 'rock',
  5: null,
};

export const HEX_EDGES: HexEdge[] = (() => {
  const edges: HexEdge[] = [];
  for (let i = 0; i < 6; i++) {
    const a = HEX_VERTICES[i];
    const b = HEX_VERTICES[(i + 1) % 6];
    const midX = (a.x + b.x) * 0.5;
    const midZ = (a.z + b.z) * 0.5;
    const midLen = Math.hypot(midX, midZ);
    const outNormalX = midX / midLen;
    const outNormalZ = midZ / midLen;
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const segLen = Math.hypot(dx, dz);
    edges.push({
      index: i,
      ax: a.x,
      az: a.z,
      bx: b.x,
      bz: b.z,
      midX,
      midZ,
      outNormalX,
      outNormalZ,
      tangentX: dx / segLen,
      tangentZ: dz / segLen,
      goalFaction: EDGE_GOAL_MAP[i],
    });
  }
  return edges;
})();

export function getGoalEdge(faction: FactionId): HexEdge {
  return HEX_EDGES[FACTION_META[faction].goalEdgeIndex];
}

export function getGoalCenter(faction: FactionId): Vec2 {
  const e = getGoalEdge(faction);
  return { x: e.midX, z: e.midZ };
}

/**
 * Center of the team's protected restart zone (in its own half, in front of its goal).
 */
export function getRestartAnchor(faction: FactionId): Vec2 {
  const e = getGoalEdge(faction);
  const distFromCenter = TUNING.HEX_APOTHEM * 0.52;
  return {
    x: e.outNormalX * distFromCenter,
    z: e.outNormalZ * distFromCenter,
  };
}

/**
 * Returns sideline bench coordinates outside the hex wall near a team's goal wing.
 */
export function getBenchSlotPosition(faction: FactionId, slotIndex: number): Vec2 {
  const e = getGoalEdge(faction);
  const sideOffset = (slotIndex === 0 ? -1 : 1) * (TUNING.GOAL_HALF_WIDTH + 5.0);
  const outDist = TUNING.HEX_APOTHEM + 4.0;
  return {
    x: e.outNormalX * outDist + e.tangentX * sideOffset,
    z: e.outNormalZ * outDist + e.tangentZ * sideOffset,
  };
}

/**
 * Checks whether a world point is inside a faction's goalkeeper crease.
 */
export function isInsideGoalCrease(x: number, z: number, faction: FactionId): boolean {
  const g = getGoalCenter(faction);
  const dist = Math.hypot(x - g.x, z - g.z);
  return dist <= TUNING.GOAL_CREASE_RADIUS;
}

export interface FormationSlot {
  squadIndex: number;
  role: AthleteRole;
  x: number;
  z: number;
}

/**
 * Generates 11 symmetrical formation anchors (1 GK + 3 DEF + 4 MID + 3 FWD)
 * oriented inside each faction's 120° hexagonal sector.
 * Local coordinates: `forward` = distance from goal toward midfield (+),
 * `lateral` = left/right along the goal tangent.
 */
const LOCAL_FORMATION: Array<{ role: AthleteRole; forward: number; lateral: number }> = [
  // 0: Goalkeeper
  { role: 'gk', forward: 2.3, lateral: 0 },
  // 1-3: Defenders
  { role: 'def', forward: 9.2, lateral: -7.2 },
  { role: 'def', forward: 8.2, lateral: 0 },
  { role: 'def', forward: 9.2, lateral: 7.2 },
  // 4-7: Midfielders
  { role: 'mid', forward: 16.5, lateral: -11.0 },
  { role: 'mid', forward: 16.0, lateral: -3.8 },
  { role: 'mid', forward: 16.0, lateral: 3.8 },
  { role: 'mid', forward: 16.5, lateral: 11.0 },
  // 8-10: Forwards
  { role: 'fwd', forward: 23.0, lateral: -7.5 },
  { role: 'fwd', forward: 25.2, lateral: 0 },
  { role: 'fwd', forward: 23.0, lateral: 7.5 },
];

export function buildFactionFormation(faction: FactionId): FormationSlot[] {
  const e = getGoalEdge(faction);
  const inX = -e.outNormalX;
  const inZ = -e.outNormalZ;

  return LOCAL_FORMATION.map((slot, squadIndex) => {
    const x = e.midX + inX * slot.forward + e.tangentX * slot.lateral;
    const z = e.midZ + inZ * slot.forward + e.tangentZ * slot.lateral;
    return {
      squadIndex,
      role: slot.role,
      x,
      z,
    };
  });
}

/**
 * Clamp an athlete inside the flat-top hexagonal pitch (staying clear of goal nets).
 */
export function clampInsideHexPitch(
  x: number,
  z: number,
  margin: number,
): { x: number; z: number; hitEdge: number } {
  let px = x;
  let pz = z;
  let hitEdge = -1;
  const maxDist = TUNING.HEX_APOTHEM - margin;

  for (let i = 0; i < HEX_EDGES.length; i++) {
    const e = HEX_EDGES[i];
    const proj = px * e.outNormalX + pz * e.outNormalZ;
    if (proj > maxDist) {
      const push = proj - maxDist;
      px -= e.outNormalX * push;
      pz -= e.outNormalZ * push;
      hitEdge = i;
    }
  }
  return { x: px, z: pz, hitEdge };
}

/**
 * Ball collision against hexagonal rebound walls & detection of goals.
 * Returns goalFaction if the ball fully crossed into a goal mouth,
 * otherwise reflects off rebound walls and goal posts cleanly.
 */
export function resolveBallPitchCollision(ball: {
  x: number;
  y: number;
  z: number;
  vx: number;
  vz: number;
}): {
  scoredGoalFaction: FactionId | null;
  hitWallEdge: number;
} {
  const maxDist = TUNING.HEX_APOTHEM - TUNING.BALL_RADIUS;
  let hitWallEdge = -1;

  for (let i = 0; i < HEX_EDGES.length; i++) {
    const e = HEX_EDGES[i];
    const proj = ball.x * e.outNormalX + ball.z * e.outNormalZ;
    const lateral = (ball.x - e.midX) * e.tangentX + (ball.z - e.midZ) * e.tangentZ;

    if (e.goalFaction !== null && Math.abs(lateral) < TUNING.GOAL_HALF_WIDTH - TUNING.BALL_RADIUS * 0.45) {
      // Ball is aligned with this goal mouth!
      if (proj > TUNING.HEX_APOTHEM + TUNING.BALL_RADIUS * 0.65 && ball.y < TUNING.GOAL_HEIGHT) {
        return { scoredGoalFaction: e.goalFaction, hitWallEdge: -1 };
      }
      // Keep inside goal box side-nets if deep inside goal mouth
      if (proj > TUNING.HEX_APOTHEM) {
        const maxLat = TUNING.GOAL_HALF_WIDTH - TUNING.BALL_RADIUS;
        if (Math.abs(lateral) > maxLat) {
          const sign = Math.sign(lateral);
          const corr = Math.abs(lateral) - maxLat;
          ball.x -= e.tangentX * sign * corr;
          ball.z -= e.tangentZ * sign * corr;
          const vTan = ball.vx * e.tangentX + ball.vz * e.tangentZ;
          if (vTan * sign > 0) {
            ball.vx -= 1.6 * vTan * e.tangentX;
            ball.vz -= 1.6 * vTan * e.tangentZ;
          }
        }
        // Back of net
        const maxBack = TUNING.HEX_APOTHEM + TUNING.GOAL_DEPTH - TUNING.BALL_RADIUS;
        if (proj > maxBack) {
          const push = proj - maxBack;
          ball.x -= e.outNormalX * push;
          ball.z -= e.outNormalZ * push;
          ball.vx *= 0.25;
          ball.vz *= 0.25;
        }
      }
      continue;
    }

    // Check goalpost corner bounce when near goal edges
    if (e.goalFaction !== null) {
      for (const side of [-1, 1]) {
        const postX = e.midX + e.tangentX * side * TUNING.GOAL_HALF_WIDTH;
        const postZ = e.midZ + e.tangentZ * side * TUNING.GOAL_HALF_WIDTH;
        const dx = ball.x - postX;
        const dz = ball.z - postZ;
        const d = Math.hypot(dx, dz);
        const minR = TUNING.BALL_RADIUS + 0.32;
        if (d < minR && d > 0.0001) {
          const nx = dx / d;
          const nz = dz / d;
          ball.x = postX + nx * minR;
          ball.z = postZ + nz * minR;
          const vn = ball.vx * nx + ball.vz * nz;
          if (vn < 0) {
            ball.vx -= (1 + TUNING.BALL_WALL_RESTITUTION) * vn * nx;
            ball.vz -= (1 + TUNING.BALL_WALL_RESTITUTION) * vn * nz;
            hitWallEdge = i;
          }
        }
      }
    }

    // Rebound wall reflection
    if (proj > maxDist) {
      const push = proj - maxDist;
      ball.x -= e.outNormalX * push;
      ball.z -= e.outNormalZ * push;
      const vn = ball.vx * e.outNormalX + ball.vz * e.outNormalZ;
      if (vn > 0) {
        ball.vx -= (1 + TUNING.BALL_WALL_RESTITUTION) * vn * e.outNormalX;
        ball.vz -= (1 + TUNING.BALL_WALL_RESTITUTION) * vn * e.outNormalZ;
        hitWallEdge = i;
      }
    }
  }

  return { scoredGoalFaction: null, hitWallEdge };
}

/**
 * Determine which rival goal a player is most closely aiming at from (px, pz)
 * along unit vector (aimX, aimZ). Returns null if aiming away from both rival goals.
 */
export function getAimedRivalGoal(
  myFaction: FactionId,
  px: number,
  pz: number,
  aimX: number,
  aimZ: number,
): FactionId | null {
  let bestFaction: FactionId | null = null;
  let bestDot = 0.35; // must be generally aiming in that hemisphere

  for (const f of FACTIONS) {
    if (f === myFaction) continue;
    const g = getGoalCenter(f);
    const dx = g.x - px;
    const dz = g.z - pz;
    const len = Math.hypot(dx, dz) || 1;
    const dot = (dx / len) * aimX + (dz / len) * aimZ;
    if (dot > bestDot) {
      bestDot = dot;
      bestFaction = f;
    }
  }
  return bestFaction;
}
