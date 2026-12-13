/**
 * Central gameplay tuning file for RPS WARS: TESSERACT.
 * All pitch geometry, physics, movement, target locking, six matchup skills,
 * reaches, timings, recovery windows, bench rules, and AI reaction values live here.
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
  PASS_ASSIST_CONE_DOT: 0.62,
  PASS_MAX_RANGE: 38.0,
  PASS_LOCK_DURATION: 0.85,
  PASS_MIN_LIVE_SPEED: 3.5, // below this speed a pass is no longer a live ground pass
  SHOT_SPEED: 34.5,
  SHOT_LIFT_VY: 4.2,
  SHOT_ASSIST_CONE_DOT: 0.86,

  // Poke (J without possession)
  POKE_WINDUP: 0.05,
  POKE_ACTIVE: 0.14,
  POKE_RECOVERY: 0.28,
  POKE_REACH: 2.75,
  POKE_ARC_DOT: 0.45,
  POKE_LUNGE_SPEED: 6.5,
  POKE_BALL_IMPULSE: 10.5,

  // Clash input & Target Lock thresholds (K without possession)
  SIGNATURE_HOLD_MIN: 0.22, // hold >= 0.22s then release triggers locked matchup skill
  SIGNATURE_CHARGE_MAX: 1.2, // visual charge cap (holding longer gives no extra benefit)
  CLASH_BALL_PROXIMITY: 10.5, // clash must land near the ball (or involve carrier)
  LOCK_TARGET_MAX_DIST: 17.5, // max distance from attacker to lock a rival on charge start
  LOCK_TARGET_BREAK_DIST: 21.5, // distance beyond which an already-locked target breaks
  LOCK_TARGET_BALL_PROXIMITY: 16.5, // locked rival must be near the ball (or carrying it)
  LOCK_TARGET_AIM_DOT: 0.32, // cosine of aim cone for locking target on charge start

  // Standard Clash (K tap without possession)
  STANDARD_WINDUP: 0.09,
  STANDARD_ACTIVE: 0.16,
  STANDARD_RECOVERY: 0.36,
  STANDARD_REACH: 3.15,
  STANDARD_ARC_DOT: 0.42,
  STANDARD_LUNGE_SPEED: 14.5,
  FRONTAL_CLASH_FACE_DOT: 0.42, // each attacker facing target
  FRONTAL_CLASH_OPPOSE_DOT: -0.35, // attackers opposing one another head-on

  // === THREE PRESSURE MOVES (football advantage, NEVER bench) ===

  // 1. ROCK -> SCISSORS: SHOULDER DRIVE
  SHOULDER_DRIVE_WINDUP: 0.08,
  SHOULDER_DRIVE_ACTIVE: 0.20,
  SHOULDER_DRIVE_RECOVERY: 0.45,
  SHOULDER_DRIVE_SPEED: 17.5,
  SHOULDER_DRIVE_REACH: 3.2,
  SHOULDER_DRIVE_ARC_DOT: 0.48,
  SHOULDER_DRIVE_COMMIT_DOT: 0.35, // Scissors committing straight into Rock's lane
  SHOULDER_DRIVE_BUMP_SPEED: 13.0,
  SHOULDER_DRIVE_STAGGER_SEC: 0.52,

  // 2. PAPER -> ROCK: WRAP
  PAPER_PRESSURE_WINDUP: 0.08,
  PAPER_PRESSURE_ACTIVE: 0.18,
  PAPER_PRESSURE_RECOVERY: 0.46,
  PAPER_PRESSURE_SPEED: 13.8,
  PAPER_PRESSURE_REACH: 3.75,
  PAPER_PRESSURE_ARC_DOT: 0.42,
  PAPER_PRESSURE_FLANK_MAX_FRONT_DOT: 0.48, // Paper must reach Rock's exposed side
  PAPER_PRESSURE_ROCK_PLANTED_SPEED: 4.8, // Rock is planted/slow or mid-action/recovering
  PAPER_PRESSURE_PULL_SPEED: 10.5,
  PAPER_PRESSURE_STAGGER_SEC: 0.48,

  // 3. SCISSORS -> PAPER: CUT THE LANE
  CUT_LANE_WINDUP: 0.05,
  CUT_LANE_ACTIVE: 0.24,
  CUT_LANE_RECOVERY: 0.46,
  CUT_LANE_SPEED: 24.0,
  CUT_LANE_INTERCEPT_RADIUS: 2.45, // physical crossing radius against live Paper ground pass
  CUT_LANE_FIRST_TOUCH_SPEED: 11.8, // controllable first-touch carry speed in cut direction

  // === THREE REVERSALS (spill ball & 10s bench, cap 2, GK crease protected) ===

  // 4. ROCK -> PAPER: BRACE
  ROCK_WINDUP: 0.03,
  ROCK_ACTIVE: 0.36,
  ROCK_RECOVERY: 0.46,
  ROCK_BRACE_RADIUS: 3.45,
  ROCK_BRACE_FRONT_DOT: 0.45,

  // 5. PAPER -> SCISSORS: FOLD & WRAP
  PAPER_EVADE_SPEED: 15.5,
  PAPER_EVADE_DURATION: 0.22,
  PAPER_EVADE_COOLDOWN: 0.55,
  PAPER_BAIT_DETECT_RADIUS: 6.4,
  PAPER_BAIT_MEMORY_SEC: 0.85,
  PAPER_WINDUP: 0.10,
  PAPER_ACTIVE: 0.18,
  PAPER_RECOVERY: 0.52,
  PAPER_WRAP_REACH: 4.15,
  PAPER_WRAP_ARC_DOT: 0.48,
  PAPER_WRAP_LUNGE_SPEED: 15.0,

  // 6. SCISSORS -> ROCK: CROSS-CUT
  SCISSORS_WINDUP: 0.07,
  SCISSORS_ACTIVE: 0.22,
  SCISSORS_RECOVERY: 0.48,
  SCISSORS_BURST_SPEED: 22.5,
  SCISSORS_REACH: 3.35,
  SCISSORS_ARC_DOT: 0.22,
  SCISSORS_FLANK_MAX_FRONT_DOT: 0.52,

  // Outcomes: Knockdown, Push, Spill, Benching
  KNOCKDOWN_SEC: 1.05,
  BENCH_DURATION_SEC: 10.0,
  BENCH_MAX_OUTFIELDERS_PER_TEAM: 2,
  SPILL_IMPULSE: 9.2,
  SPILL_UP_VY: 4.8,
  TRADE_PUSH_SPEED: 12.0,
  TRADE_STAGGER_SEC: 0.45,

  // AI Behavior, Loose-Ball Recovery, Shot/Pass Decisions, & Skill Timings
  AI_REACTION_DELAY_MIN: 0.18,
  AI_REACTION_DELAY_MAX: 0.28,
  AI_ON_BALL_DECISION_SEC: 0.16,
  AI_MIN_TOUCH_BEFORE_SHOT_SEC: 0.10,
  AI_MIN_TOUCH_BEFORE_PASS_SEC: 0.48,
  AI_CHASER_COMMIT_SEC: 0.62,
  AI_CHASER_HYSTERESIS_SEC: 0.40,
  AI_GOAL_COMMIT_SEC: 1.15,
  AI_GOAL_SWITCH_MARGIN: 0.26,
  AI_SLOW_BALL_SPEED: 2.2,
  AI_LOOSE_BALL_HORIZON_SEC: 1.35,
  AI_LOOSE_BALL_SIM_STEP: 0.05,
  AI_SHOT_MAX_RANGE: 31.5,
  AI_SHOT_SCORE_THRESHOLD: 0.36,
  AI_PASS_INTERCEPT_MARGIN: 0.10,
  AI_PASS_SCORE_THRESHOLD: 0.44,
  AI_PRESSURE_RADIUS: 4.1,
  AI_SIGNATURE_COOLDOWN: 1.85,
  AI_POKE_COOLDOWN: 0.55,
  AI_CLASH_COOLDOWN: 0.85,
  AI_CUT_LANE_HOLD_MAX: 0.78,
  AI_BRACE_HOLD_MAX: 0.70,
  AI_FOLD_HOLD_MAX: 0.72,
  AI_PRESSURE_HOLD_MAX: 0.64,
  AI_PASS_DECISION_INTERVAL: 0.45,
  AI_SHOOT_RANGE: 29.0,
  AI_GK_DIVE_SPEED: 13.5,
} as const;

export type FactionId = 'rock' | 'paper' | 'scissors';

export type MatchupSkillType =
  | 'shoulder_drive' // Rock -> Scissors (Pressure)
  | 'paper_wrap' // Paper -> Rock (Pressure)
  | 'cut_lane' // Scissors -> Paper (Pressure)
  | 'brace' // Rock -> Paper (Reversal)
  | 'fold_wrap' // Paper -> Scissors (Reversal)
  | 'cross_cut'; // Scissors -> Rock (Reversal)

export type SkillCategory = 'pressure' | 'reversal';

export interface SkillMeta {
  id: MatchupSkillType;
  name: string;
  category: SkillCategory;
  attacker: FactionId;
  target: FactionId;
  hint: string;
}

export const MATCHUP_SKILLS: Record<MatchupSkillType, SkillMeta> = {
  shoulder_drive: {
    id: 'shoulder_drive',
    name: 'Shoulder Drive',
    category: 'pressure',
    attacker: 'rock',
    target: 'scissors',
    hint: 'Drive straight through a committing Scissors to bump the ball loose',
  },
  paper_wrap: {
    id: 'paper_wrap',
    name: 'Wrap',
    category: 'pressure',
    attacker: 'paper',
    target: 'rock',
    hint: 'Steer onto a planted or recovering Rock flank to pull the ball loose',
  },
  cut_lane: {
    id: 'cut_lane',
    name: 'Cut the Lane',
    category: 'pressure',
    attacker: 'scissors',
    target: 'paper',
    hint: 'Dash across a live Paper ground pass to intercept with a clean touch',
  },
  brace: {
    id: 'brace',
    name: 'Brace',
    category: 'reversal',
    attacker: 'rock',
    target: 'paper',
    hint: 'Plant on release to counter an incoming frontal Paper clash',
  },
  fold_wrap: {
    id: 'fold_wrap',
    name: 'Fold & Wrap',
    category: 'reversal',
    attacker: 'paper',
    target: 'scissors',
    hint: 'Backstep to make Scissors miss, then wrap during recovery',
  },
  cross_cut: {
    id: 'cross_cut',
    name: 'Cross-Cut',
    category: 'reversal',
    attacker: 'scissors',
    target: 'rock',
    hint: 'Burst diagonally onto Rock’s flank during a committed move or recovery',
  },
};

export function getMatchupSkill(
  attacker: FactionId,
  target: FactionId,
): MatchupSkillType | null {
  if (attacker === target) return null;
  if (attacker === 'rock') {
    return target === 'scissors' ? 'shoulder_drive' : 'brace';
  }
  if (attacker === 'paper') {
    return target === 'rock' ? 'paper_wrap' : 'fold_wrap';
  }
  return target === 'paper' ? 'cut_lane' : 'cross_cut';
}

export function isPressureSkill(skill: MatchupSkillType): boolean {
  return MATCHUP_SKILLS[skill].category === 'pressure';
}

export function isReversalSkill(skill: MatchupSkillType): boolean {
  return MATCHUP_SKILLS[skill].category === 'reversal';
}

export const FACTIONS: readonly FactionId[] = ['rock', 'paper', 'scissors'] as const;

export interface FactionMeta {
  id: FactionId;
  name: string;
  pressureSkill: MatchupSkillType;
  reversalSkill: MatchupSkillType;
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

export const FACTION_META: Record<FactionId, FactionMeta> = {
  rock: {
    id: 'rock',
    name: 'Rock',
    pressureSkill: 'shoulder_drive',
    reversalSkill: 'brace',
    signatureName: 'Shoulder Drive / Brace',
    signatureHint: 'Pressure Scissors with Shoulder Drive · Reverse Paper with Brace',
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
    pressureSkill: 'paper_wrap',
    reversalSkill: 'fold_wrap',
    signatureName: 'Wrap / Fold & Wrap',
    signatureHint: 'Pressure Rock with Wrap · Reverse Scissors with Fold & Wrap',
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
    pressureSkill: 'cut_lane',
    reversalSkill: 'cross_cut',
    signatureName: 'Cut the Lane / Cross-Cut',
    signatureHint: 'Pressure Paper with Cut the Lane · Reverse Rock with Cross-Cut',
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
