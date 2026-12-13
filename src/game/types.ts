import type { FactionId, MatchupSkillType } from './tuning';

export type AthleteRole = 'gk' | 'def' | 'mid' | 'fwd';

export type ActionType =
  | 'none'
  | 'poke'
  | 'standard_clash'
  | MatchupSkillType;

export type ActionPhase = 'none' | 'windup' | 'active' | 'recovery';

export interface AthleteState {
  id: string;
  faction: FactionId;
  squadIndex: number; // 0 = GK, 1..10 = outfielders
  role: AthleteRole;
  x: number;
  z: number;
  vx: number;
  vz: number;
  facingX: number;
  facingZ: number;
  homeX: number;
  homeZ: number;

  // Committed action state machine (persists independently of manager selection)
  actionType: ActionType;
  actionPhase: ActionPhase;
  actionTimer: number;
  actionDirX: number;
  actionDirZ: number;
  actionTargetId: string | null; // locked rival ID for charged matchup skills
  actionCommittedHit: boolean;
  actionId: number;

  // Matchup skill charge / lock / Paper evade state
  chargingHoldSec: number; // >0 while holding K without possession
  chargeReady: boolean;
  chargeLockedTargetId: string | null;
  chargeLockedSkill: MatchupSkillType | null;
  chargeCancelledTimer: number;
  paperEvadeTimer: number;
  paperEvadeCooldown: number;
  paperEvadeDirX: number;
  paperEvadeDirZ: number;
  paperBaitTimer: number;
  baitedByPaperId: string | null;
  baitedActionId: number; // ties Paper's bait strictly to this specific missed attack!
  baitedExpireTimer: number;

  // Status timers
  knockdownTimer: number;
  staggerTimer: number;
  benchedTimer: number; // >0 means sitting on sideline bench
  stealCooldown: number;

  // Run animation phase
  stridePhase: number;
}

export interface BallState {
  x: number;
  y: number;
  z: number;
  prevX: number;
  prevZ: number;
  vx: number;
  vy: number;
  vz: number;
  carrierId: string | null;
  lastTouchFaction: FactionId | null;
  lastTouchAthleteId: string | null;
  passTargetId: string | null;
  passLockTimer: number;
  // Live ground pass origin tracking for Scissors -> Paper Cut the Lane
  isGroundPass: boolean;
  livePassOriginFaction: FactionId | null;
  livePassOriginAthleteId: string | null;
  lastWallHitEdge: number;
  lastWallHitTimer: number;
}

export type AiActionIntent =
  | 'none'
  | 'tap_clash'
  | 'charge_skill'
  | 'release_skill'
  | 'cancel_charge';

export interface ManagerInput {
  moveX: number; // screen-anchored X (-1..1)
  moveZ: number; // screen-anchored Z (-1..1)
  action1Pressed: boolean; // J: edge-triggered pass or poke
  action2Down: boolean; // K: held state (shoot w/ ball; tap=Standard Clash / hold+release=Matchup Skill)
  switchPressed: boolean; // Q: edge-triggered switch athlete
  cancelCharge?: boolean; // clean internal cancel without triggering signature or recovery
}

export interface ManagerState {
  faction: FactionId;
  isHuman: boolean;
  selectedAthleteId: string;
  aimX: number;
  aimZ: number;
  aimedGoalFaction: FactionId | null;
  prevAction2Down: boolean;
  holdDuration: number;
  holdStartedWithoutBall: boolean;
  lockedTargetId: string | null;
  lockedSkill: MatchupSkillType | null;
  chargeCancelled: boolean;
  chargeCancelReason: string | null;
  aiReactionTimer: number;
  aiSignatureCooldown: number;
  aiPassTimer: number;
  aiPendingClashDelay: number;
  aiDesiredSkill: MatchupSkillType | null;
  aiIntent: AiActionIntent;
  aiTargetId: string | null;
  aiChaserId: string | null;
  aiChaserCommitTimer: number;
  aiCoverId: string | null;
  aiSupportOutletId: string | null;
  aiFarRunnerId: string | null;
  aiAttackGoal: FactionId | null;
  aiAttackGoalTimer: number;
  aiDecisionTimer: number;
  aiPossessionAge: number;
  aiPokeCooldown: number;
  aiClashCooldown: number;
}

export type MatchPhase = 'kickoff' | 'playing' | 'goal_celebration' | 'finished';

export interface GameEvent {
  id: number;
  kind:
    | 'announcement'
    | 'goal'
    | 'pass'
    | 'shot'
    | 'poke'
    | 'wall_bank'
    | 'clash_rps'
    | 'clash_reversal'
    | 'clash_pressure'
    | 'clash_intercept'
    | 'clash_uncontested'
    | 'clash_trade'
    | 'sig_ready'
    | 'sig_cancel'
    | 'sig_trigger'
    | 'whiff';
  x: number;
  z: number;
  faction?: FactionId;
  loserFaction?: FactionId;
  benched?: boolean;
  label?: string;
  actionType?: ActionType;
  wallEdge?: number;
}

export interface MatchSnapshot {
  tick: number;
  phase: MatchPhase;
  phaseTimer: number;
  clockSec: number; // counts down from 180 to 0
  scores: Record<FactionId, number>;
  benchCounts: Record<FactionId, number>;
  restartFaction: FactionId | null;
  restartProtectionTimer: number;
  restartCenterX: number;
  restartCenterZ: number;
  lastGoalScorer: FactionId | null;
  lastGoalConceder: FactionId | null;
  winners: FactionId[];
  athletes: AthleteState[];
  ball: BallState;
  managers: Record<FactionId, ManagerState>;
  events: GameEvent[];
}

export interface HexEdge {
  index: number;
  ax: number;
  az: number;
  bx: number;
  bz: number;
  midX: number;
  midZ: number;
  outNormalX: number;
  outNormalZ: number;
  tangentX: number;
  tangentZ: number;
  goalFaction: FactionId | null;
}

// Private Room networking types
export type ConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'error';

export interface RoomPlayerInfo {
  clientId: string;
  name: string;
  faction: FactionId | null;
  ready: boolean;
}

export interface RoomStatePayload {
  code: string;
  players: RoomPlayerInfo[];
  started: boolean;
  hostClientId: string;
}
