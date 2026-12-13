/**
 * Central gameplay tuning file for RPS WARS: TESSERACT.
 * All pitch geometry, physics, movement, clash reaches, timings,
 * recovery windows, bench rules, and AI reaction values live here.
 */

export const TUNING = {
  // Simulation timing
  FIXED_DT: 1 / 60,
  MATCH_DURATION_SEC: 180,
  GOAL_CELEBRATION_SEC: 2.2,
  KICKOFF_HOLD_SEC: 0.9,

  // Flat-top hexagonal pitch dimensions (world units, XZ plane)
  HEX_RADIUS: 38, // center to vertex
  HEX_APOTHEM: 38 * (Math.sqrt(3) / 2), // ~32.909, center to edge midpoint
  GOAL_HALF_WIDTH: 7.4, // total goal opening = 14.8 units (edge length = 38)
  GOAL_DEPTH: 4.4,
  GOAL_HEIGHT: 4.2,
  GOAL_CREASE_RADIUS: 9.2, // keeper bench-protection radius around goal center
  RESTART_ZONE_RADIUS: 13.5, // protected restart area radius around conceding half anchor
  RESTART_PROTECTION_SEC: 4.2,
  WALL_HEIGHT: 1.5,

  // Athletes
  SQUAD_SIZE: 11, // 1 goalkeeper + 10 outfielders per faction
  ATHLETE_RADIUS: 0.92,
  GK_RADIUS: 1.05,
  OUTFIELD_SPEED: 11.4,
  CARRIER_SPEED_MULT: 0.91,
  AI_OUTFIELD_SPEED_MULT: 0.95,
  GK_SPEED: 9.8,
  ATHLETE_ACCEL: 58.0,
  TURN_RATE: 18.0,

  // Ball physics
  BALL_RADIUS: 0.62,
  BALL_GRAVITY: 26.0,
  BALL_GROUND_FRICTION: 1.95,
  BALL_WALL_RESTITUTION: 0.84,
  BALL_GROUND_BOUNCE: 0.56,
  BALL_DRIBBLE_OFFSET: 1.25,
  BALL_PICKUP_RADIUS: 1.48,
  BALL_PICKUP_HEIGHT_MAX: 1.75,
  BALL_STEAL_COOLDOWN: 0.24,

  // Passing & Shooting
  PASS_SPEED: 25.5,
  PASS_ASSIST_CONE_DOT: 0.62, // cosine of assist half-angle (~51 deg)
  PASS_MAX_RANGE: 38.0,
  PASS_LOCK_DURATION: 0.85,
  SHOT_SPEED: 34.5,
  SHOT_LIFT_VY: 4.2,
  SHOT_ASSIST_CONE_DOT: 0.86, // subtle assist toward rival goal when aimed near it

  // Poke (J without possession)
  POKE_WINDUP: 0.05,
  POKE_ACTIVE: 0.14,
  POKE_RECOVERY: 0.28,
  POKE_REACH: 2.75,
  POKE_ARC_DOT: 0.45,
  POKE_LUNGE_SPEED: 6.5,
  POKE_BALL_IMPULSE: 10.5,

  // Clash input thresholds (K without possession)
  SIGNATURE_HOLD_MIN: 0.22, // hold >= 0.22s then release triggers signature
  SIGNATURE_CHARGE_MAX: 1.2, // visual charge cap (holding longer gives no extra benefit)
  CLASH_BALL_PROXIMITY: 9.5, // clash must land near the ball (or involve carrier)

  // Standard Clash (K tap without possession)
  STANDARD_WINDUP: 0.09,
  STANDARD_ACTIVE: 0.16,
  STANDARD_RECOVERY: 0.36,
  STANDARD_REACH: 3.15,
  STANDARD_ARC_DOT: 0.42,
  STANDARD_LUNGE_SPEED: 14.5,

  // Scissors Signature — Cross-Cut (release with sideways aim)
  SCISSORS_WINDUP: 0.07,
  SCISSORS_ACTIVE: 0.22,
  SCISSORS_RECOVERY: 0.48,
  SCISSORS_BURST_SPEED: 22.5,
  SCISSORS_REACH: 3.35,
  SCISSORS_ARC_DOT: 0.22,
  SCISSORS_FLANK_MAX_FRONT_DOT: 0.52, // defender facing dot < 0.52 means Scissors reached their flank/side
  SCISSORS_SIDEWAYS_MIN_SIN: 0.25, // sideways aim threshold relative to rival or current facing

  // Rock Signature — Brace (plant on release; active window starts ONLY on release)
  ROCK_WINDUP: 0.03,
  ROCK_ACTIVE: 0.36,
  ROCK_RECOVERY: 0.46,
  ROCK_BRACE_RADIUS: 3.45,
  ROCK_BRACE_FRONT_DOT: 0.45, // incoming clash must arrive from Rock's front cone

  // Paper Signature — Fold & Wrap (backstep on hold + moving back; wrap forward on release)
  PAPER_EVADE_SPEED: 15.5,
  PAPER_EVADE_DURATION: 0.22,
  PAPER_EVADE_COOLDOWN: 0.55,
  PAPER_BAIT_DETECT_RADIUS: 6.2, // rival missing a clash near Paper marks them baited
  PAPER_BAIT_MEMORY_SEC: 0.85,
  PAPER_WINDUP: 0.10,
  PAPER_ACTIVE: 0.18,
  PAPER_RECOVERY: 0.52, // visible recovery on miss
  PAPER_WRAP_REACH: 4.15, // slightly longer reach than standard clash (3.15)
  PAPER_WRAP_ARC_DOT: 0.48,
  PAPER_WRAP_LUNGE_SPEED: 15.0,

  // Outcomes: Knockdown, Push, Spill, Benching
  KNOCKDOWN_SEC: 1.05,
  BENCH_DURATION_SEC: 10.0,
  BENCH_MAX_OUTFIELDERS_PER_TEAM: 2,
  SPILL_IMPULSE: 9.2,
  SPILL_UP_VY: 4.8,
  TRADE_PUSH_SPEED: 12.0,
  TRADE_STAGGER_SEC: 0.45,

  // AI Behavior & Reaction Delays (readable & baitable)
  AI_REACTION_DELAY_MIN: 0.24,
  AI_REACTION_DELAY_MAX: 0.36,
  AI_SIGNATURE_COOLDOWN: 3.2,
  AI_PASS_DECISION_INTERVAL: 0.45,
  AI_SHOOT_RANGE: 22.5,
  AI_GK_DIVE_SPEED: 13.5,
} as const;

export type FactionId = 'rock' | 'paper' | 'scissors';

export const FACTIONS: readonly FactionId[] = ['rock', 'paper', 'scissors'] as const;

export interface FactionMeta {
  id: FactionId;
  name: string;
  signatureName: string;
  signatureHint: string;
  beats: FactionId;
  losesTo: FactionId;
  colorHex: string;
  colorNum: number;
  accentHex: string;
  accentNum: number;
  darkHex: string;
  darkNum: number;
  goalEdgeIndex: number; // edge index on flat-top hexagon (0..5)
}

/**
 * Flat-top hexagon edges (outward normal angles in XZ plane, 0 = +X, +90deg = +Z):
 * Edge 0: -90 deg (Top / -Z)          -> Scissors goal
 * Edge 1: -30 deg (Top-Right)         -> Rebound wall
 * Edge 2: +30 deg (Bottom-Right)      -> Paper goal
 * Edge 3: +90 deg (Bottom / +Z)       -> Rebound wall (unobstructed camera foreground!)
 * Edge 4: +150 deg (Bottom-Left)      -> Rock goal
 * Edge 5: -150 deg (Top-Left)         -> Rebound wall
 */
export const FACTION_META: Record<FactionId, FactionMeta> = {
  rock: {
    id: 'rock',
    name: 'Rock',
    signatureName: 'Brace',
    signatureHint: 'Release to plant and counter frontal clashes',
    beats: 'scissors',
    losesTo: 'paper',
    colorHex: '#F59E0B',
    colorNum: 0xf59e0b,
    accentHex: '#FEF3C7',
    accentNum: 0xfef3c7,
    darkHex: '#451A03',
    darkNum: 0x451a03,
    goalEdgeIndex: 4, // Bottom-Left
  },
  paper: {
    id: 'paper',
    name: 'Paper',
    signatureName: 'Fold & Wrap',
    signatureHint: 'Hold + move back to evade, release toward recovering rival',
    beats: 'rock',
    losesTo: 'scissors',
    colorHex: '#38BDF8',
    colorNum: 0x38bdf8,
    accentHex: '#E0F2FE',
    accentNum: 0xe0f2fe,
    darkHex: '#0C4A6E',
    darkNum: 0x0c4a6e,
    goalEdgeIndex: 2, // Bottom-Right
  },
  scissors: {
    id: 'scissors',
    name: 'Scissors',
    signatureName: 'Cross-Cut',
    signatureHint: 'Release with sideways aim to cut a rival flank mid-move',
    beats: 'paper',
    losesTo: 'rock',
    colorHex: '#F43F5E',
    colorNum: 0xf43f5e,
    accentHex: '#E2E8F0',
    accentNum: 0xe2e8f0,
    darkHex: '#4C0519',
    darkNum: 0x4c0519,
    goalEdgeIndex: 0, // Top
  },
};

export function rpsBeats(attacker: FactionId, defender: FactionId): boolean {
  return FACTION_META[attacker].beats === defender;
}
