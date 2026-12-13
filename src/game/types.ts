import type { FactionId } from './tuning';

export type AthleteRole = 'gk' | 'def' | 'mid' | 'fwd';

export type ActionType =
  | 'none'
  | 'poke'
  | 'standard_clash'
  | 'sig_scissors'
  | 'sig_rock'
  | 'sig_paper';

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
  actionCommittedHit: boolean;
  actionId: number;

  // Signature charge / Paper evade state
  chargingHoldSec: number; // >0 while holding K without possession
  chargeReady: boolean;
  paperEvadeTimer: number;
  paperEvadeCooldown: number;
  paperEvadeDirX: number;
  paperEvadeDirZ: number;
  paperBaitTimer: number; // time remaining where this Paper athlete has a live bait window
  baitedByPaperId: string | null; // set on an attacker who missed near a Paper athlete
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
  vx: number;
  vy: number;
  vz: number;
  carrierId: string | null;
  lastTouchFaction: FactionId | null;
  lastTouchAthleteId: string | null;
  passTargetId: string | null;
  passLockTimer: number;
  lastWallHitEdge: number;
  lastWallHitTimer: number;
}

export interface ManagerInput {
  moveX: number; // screen-anchored X (-1..1)
  moveZ: number; // screen-anchored Z (-1..1)
  action1Pressed: boolean; // J: edge-triggered pass or poke
  action2Down: boolean; // K: held state (shoot on press w/ ball; tap=clash / hold+release=signature w/o ball)
  switchPressed: boolean; // Q: edge-triggered switch athlete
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
  aiReactionTimer: number;
  aiSignatureCooldown: number;
  aiPassTimer: number;
  aiPendingClashDelay: number;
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
    | 'clash_signature'
    | 'clash_uncontested'
    | 'clash_trade'
    | 'sig_ready'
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
