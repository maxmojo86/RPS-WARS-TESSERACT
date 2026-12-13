import { isInsideGoalCrease } from './hexPitch';
import {
  FACTION_META,
  MATCHUP_SKILLS,
  TUNING,
  rpsBeats,
  type FactionId,
  type MatchupSkillType,
} from './tuning';
import type { ActionType, AthleteState, BallState, GameEvent } from './types';

export type ClashOutcomeKind =
  | 'reversal'
  | 'pressure'
  | 'rps'
  | 'uncontested'
  | 'trade';

export interface ClashOutcome {
  priority: number;
  winnerId: string | null;
  loserId: string | null;
  type: ClashOutcomeKind;
  benchLoser: boolean;
  pushBothIds?: [string, string];
  spillBall: boolean;
  pullTowardWinner?: boolean;
  midX: number;
  midZ: number;
  winnerFaction?: FactionId;
  loserFaction?: FactionId;
  actionType?: ActionType;
  winnerActionId?: number;
  loserActionId?: number;
}

interface FrozenAthlete {
  id: string;
  faction: FactionId;
  role: AthleteState['role'];
  x: number;
  z: number;
  vx: number;
  vz: number;
  facingX: number;
  facingZ: number;
  actionType: ActionType;
  actionPhase: AthleteState['actionPhase'];
  actionDirX: number;
  actionDirZ: number;
  actionTargetId: string | null;
  actionCommittedHit: boolean;
  actionId: number;
  baitedByPaperId: string | null;
  baitedActionId: number;
  baitedExpireTimer: number;
  paperBaitTimer: number;
  knockdownTimer: number;
  benchedTimer: number;
  staggerTimer: number;
}

function isOffensiveChargedSkill(t: ActionType): t is MatchupSkillType {
  return (
    t === 'shoulder_drive' ||
    t === 'paper_wrap' ||
    t === 'fold_wrap' ||
    t === 'cross_cut'
  );
}

function getActionReachAndArc(t: ActionType): { reach: number; arcDot: number } {
  switch (t) {
    case 'standard_clash':
      return { reach: TUNING.STANDARD_REACH, arcDot: TUNING.STANDARD_ARC_DOT };
    case 'shoulder_drive':
      return { reach: TUNING.SHOULDER_DRIVE_REACH, arcDot: TUNING.SHOULDER_DRIVE_ARC_DOT };
    case 'paper_wrap':
      return { reach: TUNING.PAPER_PRESSURE_REACH, arcDot: TUNING.PAPER_PRESSURE_ARC_DOT };
    case 'fold_wrap':
      return { reach: TUNING.PAPER_WRAP_REACH, arcDot: TUNING.PAPER_WRAP_ARC_DOT };
    case 'cross_cut':
      return { reach: TUNING.SCISSORS_REACH, arcDot: TUNING.SCISSORS_ARC_DOT };
    default:
      return { reach: 0, arcDot: 1 };
  }
}

function doesActionConnectGeometry(attacker: FrozenAthlete, defender: FrozenAthlete): boolean {
  if (attacker.actionPhase !== 'active') return false;
  if (attacker.actionCommittedHit) return false;
  if (defender.benchedTimer > 0 || defender.knockdownTimer > 0) return false;

  const { reach, arcDot } = getActionReachAndArc(attacker.actionType);
  if (reach <= 0) return false;

  const dx = defender.x - attacker.x;
  const dz = defender.z - attacker.z;
  const dist = Math.hypot(dx, dz);
  const defRadius = defender.role === 'gk' ? TUNING.GK_RADIUS : TUNING.ATHLETE_RADIUS;

  if (dist > reach + defRadius) return false;
  if (dist < 0.001) return true;

  const dirX = dx / dist;
  const dirZ = dz / dist;
  const dot = dirX * attacker.actionDirX + dirZ * attacker.actionDirZ;
  return dot >= arcDot;
}

function doesStandardHitConnect(attacker: FrozenAthlete, defender: FrozenAthlete): boolean {
  if (attacker.actionType !== 'standard_clash') return false;
  return doesActionConnectGeometry(attacker, defender);
}

/**
 * Charged skills work ONLY against their locked rival target!
 */
function doesLockedSkillHitConnect(attacker: FrozenAthlete, defender: FrozenAthlete): boolean {
  if (!isOffensiveChargedSkill(attacker.actionType)) return false;
  if (attacker.actionTargetId !== defender.id) return false;
  return doesActionConnectGeometry(attacker, defender);
}

/**
 * Evaluates whether `subject` satisfies one of the THREE REVERSALS against its locked rival:
 * 1. Rock -> Paper: Brace (active window started on release, frontal Paper clash)
 * 2. Paper -> Scissors: Fold & Wrap (baited locked Scissors' specific missed attack, connects in recovery)
 * 3. Scissors -> Rock: Cross-Cut (reaches locked Rock's flank during Rock's committed move or recovery)
 */
function meetsReversalCondition(
  subject: FrozenAthlete,
  rival: FrozenAthlete,
  subjectSkillHitsRival: boolean,
  rivalAnyHitsSubject: boolean,
): boolean {
  // Strictly locked target only!
  if (subject.actionTargetId !== rival.id) return false;
  if (subject.actionCommittedHit) return false;

  // 1. ROCK -> PAPER: BRACE
  if (subject.actionType === 'brace' && subject.actionPhase === 'active') {
    if (rival.faction !== 'paper') return false;
    if (!rivalAnyHitsSubject) return false;
    const dx = rival.x - subject.x;
    const dz = rival.z - subject.z;
    const dist = Math.hypot(dx, dz);
    if (dist > TUNING.ROCK_BRACE_RADIUS + TUNING.ATHLETE_RADIUS) return false;
    const dirX = dist > 0.001 ? dx / dist : subject.actionDirX;
    const dirZ = dist > 0.001 ? dz / dist : subject.actionDirZ;
    const frontDot = dirX * subject.actionDirX + dirZ * subject.actionDirZ;
    return frontDot >= TUNING.ROCK_BRACE_FRONT_DOT;
  }

  // 2. PAPER -> SCISSORS: FOLD & WRAP
  if (subject.actionType === 'fold_wrap' && subject.actionPhase === 'active' && subjectSkillHitsRival) {
    if (rival.faction !== 'scissors') return false;
    // Must be tied to that specific missed attack from the locked Scissors athlete!
    const baitedSpecificAttack =
      rival.baitedByPaperId === subject.id &&
      rival.baitedActionId > 0 &&
      rival.baitedActionId === rival.actionId &&
      rival.baitedExpireTimer > 0;
    const rivalUnrecoveredMiss =
      rival.actionType !== 'none' &&
      !rival.actionCommittedHit &&
      rival.actionPhase === 'recovery';
    return baitedSpecificAttack && rivalUnrecoveredMiss;
  }

  // 3. SCISSORS -> ROCK: CROSS-CUT
  if (subject.actionType === 'cross_cut' && subject.actionPhase === 'active' && subjectSkillHitsRival) {
    if (rival.faction !== 'rock') return false;
    const rivalCommittedOrRecovering =
      rival.actionType !== 'none' &&
      (rival.actionPhase === 'windup' ||
        rival.actionPhase === 'active' ||
        rival.actionPhase === 'recovery');
    if (!rivalCommittedOrRecovering) return false;

    const dx = subject.x - rival.x;
    const dz = subject.z - rival.z;
    const dist = Math.hypot(dx, dz) || 1;
    const toScissorsX = dx / dist;
    const toScissorsZ = dz / dist;

    const rivalFaceX = rival.actionType !== 'none' ? rival.actionDirX : rival.facingX;
    const rivalFaceZ = rival.actionType !== 'none' ? rival.actionDirZ : rival.facingZ;
    const frontDot = toScissorsX * rivalFaceX + toScissorsZ * rivalFaceZ;
    return frontDot < TUNING.SCISSORS_FLANK_MAX_FRONT_DOT;
  }

  return false;
}

/**
 * Evaluates whether `subject` satisfies one of the melee PRESSURE MOVES against its locked rival:
 * 1. Rock -> Scissors: Shoulder Drive (catches Scissors committing straight into Rock's lane)
 * 2. Paper -> Rock: Wrap (reaches flank of a planted or recovering Rock)
 * (Note: Scissors -> Paper Cut the Lane is resolved physically against live ground passes in MatchEngine.)
 */
function meetsPressureCondition(
  subject: FrozenAthlete,
  rival: FrozenAthlete,
  subjectSkillHitsRival: boolean,
): boolean {
  // Strictly locked target only!
  if (subject.actionTargetId !== rival.id) return false;
  if (subject.actionCommittedHit) return false;
  if (!subjectSkillHitsRival) return false;

  // 1. ROCK -> SCISSORS: SHOULDER DRIVE
  if (subject.actionType === 'shoulder_drive' && subject.actionPhase === 'active') {
    if (rival.faction !== 'scissors') return false;

    const dx = subject.x - rival.x;
    const dz = subject.z - rival.z;
    const dist = Math.hypot(dx, dz) || 1;
    const toRockX = dx / dist;
    const toRockZ = dz / dist;

    // Scissors must be committing straight into Rock's lane (moving or lunging toward Rock)
    const rivalSpeed = Math.hypot(rival.vx, rival.vz);
    const rivalInStraightAction =
      rival.actionType === 'standard_clash' ||
      rival.actionType === 'poke' ||
      rival.actionType === 'cut_lane';

    let approachX = rival.facingX;
    let approachZ = rival.facingZ;
    let isCommitting = false;

    if (rivalInStraightAction && (rival.actionPhase === 'windup' || rival.actionPhase === 'active')) {
      approachX = rival.actionDirX;
      approachZ = rival.actionDirZ;
      isCommitting = true;
    } else if (rivalSpeed >= 2.2) {
      approachX = rival.vx / rivalSpeed;
      approachZ = rival.vz / rivalSpeed;
      isCommitting = true;
    }

    if (!isCommitting) return false;
    const commitDot = approachX * toRockX + approachZ * toRockZ;
    return commitDot >= TUNING.SHOULDER_DRIVE_COMMIT_DOT;
  }

  // 2. PAPER -> ROCK: WRAP
  if (subject.actionType === 'paper_wrap' && subject.actionPhase === 'active') {
    if (rival.faction !== 'rock') return false;

    const dx = subject.x - rival.x;
    const dz = subject.z - rival.z;
    const dist = Math.hypot(dx, dz) || 1;
    const toPaperX = dx / dist;
    const toPaperZ = dz / dist;

    // Rock's current facing (committed action direction if mid-action, else facing)
    const rockFaceX = rival.actionType !== 'none' ? rival.actionDirX : rival.facingX;
    const rockFaceZ = rival.actionType !== 'none' ? rival.actionDirZ : rival.facingZ;
    const frontDot = toPaperX * rockFaceX + toPaperZ * rockFaceZ;

    // Paper must have reached Rock's exposed side/flank!
    if (frontDot >= TUNING.PAPER_PRESSURE_FLANK_MAX_FRONT_DOT) return false;

    // Rock must be planted (low movement speed) or mid-action / recovering!
    const rockSpeed = Math.hypot(rival.vx, rival.vz);
    const rockPlantedOrRecovering =
      rockSpeed <= TUNING.PAPER_PRESSURE_ROCK_PLANTED_SPEED ||
      rival.actionType === 'brace' ||
      rival.actionPhase === 'recovery' ||
      rival.actionPhase === 'windup' ||
      rival.actionPhase === 'active';

    return rockPlantedOrRecovering;
  }

  return false;
}

/**
 * Checks whether two standard clashes are truly connecting head-on / frontally.
 */
function isEvenFrontalStandardClash(A: FrozenAthlete, B: FrozenAthlete): boolean {
  if (A.actionType !== 'standard_clash' || B.actionType !== 'standard_clash') return false;
  const dx = B.x - A.x;
  const dz = B.z - A.z;
  const dist = Math.hypot(dx, dz);
  if (dist < 0.001) {
    return A.actionDirX * B.actionDirX + A.actionDirZ * B.actionDirZ <= TUNING.FRONTAL_CLASH_OPPOSE_DOT;
  }
  const abX = dx / dist;
  const abZ = dz / dist;
  const dotA = A.actionDirX * abX + A.actionDirZ * abZ;
  const dotB = B.actionDirX * -abX + B.actionDirZ * -abZ;
  const opposeDot = A.actionDirX * B.actionDirX + A.actionDirZ * B.actionDirZ;
  return (
    dotA >= TUNING.FRONTAL_CLASH_FACE_DOT &&
    dotB >= TUNING.FRONTAL_CLASH_FACE_DOT &&
    opposeDot <= TUNING.FRONTAL_CLASH_OPPOSE_DOT
  );
}

/**
 * Pure simultaneous snapshot clash resolution.
 * Evaluates all pairs symmetrically from one frozen snapshot and sorts outcomes
 * strictly by competitive priority — independent of athlete array order.
 */
export function resolveClashesFromSnapshot(
  athletes: AthleteState[],
  ball: BallState,
  restartProtectedFaction: FactionId | null,
  restartCenterX: number,
  restartCenterZ: number,
): ClashOutcome[] {
  const frozen: FrozenAthlete[] = athletes.map((a) => ({
    id: a.id,
    faction: a.faction,
    role: a.role,
    x: a.x,
    z: a.z,
    vx: a.vx,
    vz: a.vz,
    facingX: a.facingX,
    facingZ: a.facingZ,
    actionType: a.actionType,
    actionPhase: a.actionPhase,
    actionDirX: a.actionDirX,
    actionDirZ: a.actionDirZ,
    actionTargetId: a.actionTargetId,
    actionCommittedHit: a.actionCommittedHit,
    actionId: a.actionId,
    baitedByPaperId: a.baitedByPaperId,
    baitedActionId: a.baitedActionId,
    baitedExpireTimer: a.baitedExpireTimer,
    paperBaitTimer: a.paperBaitTimer,
    knockdownTimer: a.knockdownTimer,
    benchedTimer: a.benchedTimer,
    staggerTimer: a.staggerTimer,
  }));

  const outcomes: ClashOutcome[] = [];

  for (let i = 0; i < frozen.length; i++) {
    const A = frozen[i];
    if (A.benchedTimer > 0 || A.knockdownTimer > 0) continue;

    for (let j = i + 1; j < frozen.length; j++) {
      const B = frozen[j];
      if (B.faction === A.faction) continue;
      if (B.benchedTimer > 0 || B.knockdownTimer > 0) continue;

      // Skip protected athletes inside active restart zone
      if (restartProtectedFaction) {
        if (
          A.faction === restartProtectedFaction &&
          Math.hypot(A.x - restartCenterX, A.z - restartCenterZ) <= TUNING.RESTART_ZONE_RADIUS
        ) {
          continue;
        }
        if (
          B.faction === restartProtectedFaction &&
          Math.hypot(B.x - restartCenterX, B.z - restartCenterZ) <= TUNING.RESTART_ZONE_RADIUS
        ) {
          continue;
        }
      }

      // Clashes must occur near the ball (or involve the ball carrier)
      const nearBall =
        ball.carrierId === A.id ||
        ball.carrierId === B.id ||
        Math.hypot(A.x - ball.x, A.z - ball.z) <= TUNING.CLASH_BALL_PROXIMITY ||
        Math.hypot(B.x - ball.x, B.z - ball.z) <= TUNING.CLASH_BALL_PROXIMITY;
      if (!nearBall) continue;

      // Symmetrically evaluate hits & skill conditions
      const stdHitA = doesStandardHitConnect(A, B);
      const stdHitB = doesStandardHitConnect(B, A);
      const skillHitA = doesLockedSkillHitConnect(A, B);
      const skillHitB = doesLockedSkillHitConnect(B, A);
      const anyHitA = stdHitA || skillHitA;
      const anyHitB = stdHitB || skillHitB;

      const revWinA = meetsReversalCondition(A, B, skillHitA, anyHitB);
      const revWinB = meetsReversalCondition(B, A, skillHitB, anyHitA);
      const pressWinA = meetsPressureCondition(A, B, skillHitA);
      const pressWinB = meetsPressureCondition(B, A, skillHitB);

      if (!anyHitA && !anyHitB && !revWinA && !revWinB) continue;

      const midX = (A.x + B.x) * 0.5;
      const midZ = (A.z + B.z) * 0.5;
      const involvesCarrier = ball.carrierId === A.id || ball.carrierId === B.id;

      // PRIORITY 1: REVERSALS (a valid reversal beats a valid pressure move in the same exchange!)
      if (revWinA && revWinB) {
        outcomes.push({
          priority: 4,
          winnerId: null,
          loserId: null,
          type: 'trade',
          benchLoser: false,
          pushBothIds: [A.id, B.id],
          spillBall: involvesCarrier,
          midX,
          midZ,
          winnerActionId: A.actionId,
          loserActionId: B.actionId,
        });
        continue;
      }

      if (revWinA && !revWinB) {
        outcomes.push({
          priority: 4,
          winnerId: A.id,
          loserId: B.id,
          type: 'reversal',
          benchLoser: true,
          spillBall: involvesCarrier,
          midX,
          midZ,
          winnerFaction: A.faction,
          loserFaction: B.faction,
          actionType: A.actionType,
          winnerActionId: A.actionId,
          loserActionId: B.actionId,
        });
        continue;
      }

      if (revWinB && !revWinA) {
        outcomes.push({
          priority: 4,
          winnerId: B.id,
          loserId: A.id,
          type: 'reversal',
          benchLoser: true,
          spillBall: involvesCarrier,
          midX,
          midZ,
          winnerFaction: B.faction,
          loserFaction: A.faction,
          actionType: B.actionType,
          winnerActionId: B.actionId,
          loserActionId: A.actionId,
        });
        continue;
      }

      // PRIORITY 2: PRESSURE MOVES (football advantage, NEVER bench!)
      if (pressWinA && pressWinB) {
        outcomes.push({
          priority: 3,
          winnerId: null,
          loserId: null,
          type: 'trade',
          benchLoser: false,
          pushBothIds: [A.id, B.id],
          spillBall: involvesCarrier,
          midX,
          midZ,
          winnerActionId: A.actionId,
          loserActionId: B.actionId,
        });
        continue;
      }

      if (pressWinA && !pressWinB) {
        outcomes.push({
          priority: 3,
          winnerId: A.id,
          loserId: B.id,
          type: 'pressure',
          benchLoser: false,
          spillBall: ball.carrierId === B.id,
          pullTowardWinner: A.actionType === 'paper_wrap',
          midX,
          midZ,
          winnerFaction: A.faction,
          loserFaction: B.faction,
          actionType: A.actionType,
          winnerActionId: A.actionId,
          loserActionId: B.actionId,
        });
        continue;
      }

      if (pressWinB && !pressWinA) {
        outcomes.push({
          priority: 3,
          winnerId: B.id,
          loserId: A.id,
          type: 'pressure',
          benchLoser: false,
          spillBall: ball.carrierId === A.id,
          pullTowardWinner: B.actionType === 'paper_wrap',
          midX,
          midZ,
          winnerFaction: B.faction,
          loserFaction: A.faction,
          actionType: B.actionType,
          winnerActionId: B.actionId,
          loserActionId: A.actionId,
        });
        continue;
      }

      // PRIORITY 3: UNANSWERED STANDARD HIT (knocks down any rival, even natural counter!)
      if (stdHitA && !anyHitB) {
        outcomes.push({
          priority: 2,
          winnerId: A.id,
          loserId: B.id,
          type: 'uncontested',
          benchLoser: false,
          spillBall: ball.carrierId === B.id,
          midX,
          midZ,
          winnerFaction: A.faction,
          loserFaction: B.faction,
          actionType: A.actionType,
          winnerActionId: A.actionId,
          loserActionId: B.actionId,
        });
        continue;
      }

      if (stdHitB && !anyHitA) {
        outcomes.push({
          priority: 2,
          winnerId: B.id,
          loserId: A.id,
          type: 'uncontested',
          benchLoser: false,
          spillBall: ball.carrierId === A.id,
          midX,
          midZ,
          winnerFaction: B.faction,
          loserFaction: A.faction,
          actionType: B.actionType,
          winnerActionId: B.actionId,
          loserActionId: A.actionId,
        });
        continue;
      }

      // PRIORITY 4: NARROWED CLASSIC RPS CYCLE (strictly both standard frontal clashes!)
      if (stdHitA && stdHitB && isEvenFrontalStandardClash(A, B)) {
        const aWins = rpsBeats(A.faction, B.faction);
        const winner = aWins ? A : B;
        const loser = aWins ? B : A;
        outcomes.push({
          priority: 2,
          winnerId: winner.id,
          loserId: loser.id,
          type: 'rps',
          benchLoser: true,
          spillBall: involvesCarrier,
          midX,
          midZ,
          winnerFaction: winner.faction,
          loserFaction: loser.faction,
          actionType: winner.actionType,
          winnerActionId: winner.actionId,
          loserActionId: loser.actionId,
        });
        continue;
      }

      // PRIORITY 5: FALLBACK MUTUAL CONTACT SEPARATION
      // Both offensive hits connected, but neither met a valid skill nor an even frontal RPS clash.
      // Require physical contact proximity when unmet charged skills overlap so flank-bursts don't air-trade early.
      if (anyHitA && anyHitB) {
        const pairDist = Math.hypot(B.x - A.x, B.z - A.z);
        const bothStandard = stdHitA && stdHitB;
        if (bothStandard || pairDist <= TUNING.ATHLETE_RADIUS * 2 + 1.15) {
          outcomes.push({
            priority: 1,
            winnerId: null,
            loserId: null,
            type: 'trade',
            benchLoser: false,
            pushBothIds: [A.id, B.id],
            spillBall: involvesCarrier,
            midX,
            midZ,
            winnerActionId: A.actionId,
            loserActionId: B.actionId,
          });
        }
      }
    }
  }

  // Deterministic priority sort independent of athlete array order
  outcomes.sort((x, y) => {
    if (y.priority !== x.priority) return y.priority - x.priority;
    const xKey = [x.winnerId ?? '', x.loserId ?? '', ...(x.pushBothIds ?? [])].sort().join('|');
    const yKey = [y.winnerId ?? '', y.loserId ?? '', ...(y.pushBothIds ?? [])].sort().join('|');
    return xKey.localeCompare(yKey);
  });

  return outcomes;
}

/**
 * Applies resolved clash outcomes once per action from the frozen snapshot,
 * keeping one authoritative ball throughout simultaneous three-team exchanges.
 */
export function applyClashOutcomes(
  outcomes: ClashOutcome[],
  athletesById: Map<string, AthleteState>,
  benchCounts: Record<FactionId, number>,
  ball: BallState,
  emitEvent: (ev: Omit<GameEvent, 'id'>) => void,
): void {
  if (outcomes.length === 0) return;

  const consumedActions = new Set<number>();
  const resolvedAthletes = new Set<string>();
  let ballAlreadySpilledThisTick = false;

  for (const outcome of outcomes) {
    if (outcome.type === 'trade' && outcome.pushBothIds) {
      const a = athletesById.get(outcome.pushBothIds[0]);
      const b = athletesById.get(outcome.pushBothIds[1]);
      if (!a || !b) continue;
      if (resolvedAthletes.has(a.id) || resolvedAthletes.has(b.id)) continue;
      if (a.actionId > 0 && consumedActions.has(a.actionId)) continue;
      if (b.actionId > 0 && consumedActions.has(b.actionId)) continue;

      resolvedAthletes.add(a.id);
      resolvedAthletes.add(b.id);
      if (a.actionId > 0) consumedActions.add(a.actionId);
      if (b.actionId > 0) consumedActions.add(b.actionId);

      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const dist = Math.hypot(dx, dz) || 1;
      const nx = dx / dist;
      const nz = dz / dist;
      a.vx = -nx * TUNING.TRADE_PUSH_SPEED;
      a.vz = -nz * TUNING.TRADE_PUSH_SPEED;
      b.vx = nx * TUNING.TRADE_PUSH_SPEED;
      b.vz = nz * TUNING.TRADE_PUSH_SPEED;
      a.staggerTimer = Math.max(a.staggerTimer, TUNING.TRADE_STAGGER_SEC);
      b.staggerTimer = Math.max(b.staggerTimer, TUNING.TRADE_STAGGER_SEC);
      a.actionCommittedHit = true;
      b.actionCommittedHit = true;
      a.actionPhase = 'recovery';
      b.actionPhase = 'recovery';
      a.actionTimer = 0;
      b.actionTimer = 0;

      if (
        !ballAlreadySpilledThisTick &&
        outcome.spillBall &&
        (ball.carrierId === a.id || ball.carrierId === b.id)
      ) {
        spillBallFromClash(ball, outcome.midX, outcome.midZ, -nz, nx);
        ballAlreadySpilledThisTick = true;
      }

      emitEvent({
        kind: 'clash_trade',
        x: outcome.midX,
        z: outcome.midZ,
        label: 'CLASH SEPARATION — BALL SPILLED',
      });
      continue;
    }

    if (!outcome.winnerId || !outcome.loserId) continue;
    const winner = athletesById.get(outcome.winnerId);
    const loser = athletesById.get(outcome.loserId);
    if (!winner || !loser) continue;
    if (resolvedAthletes.has(winner.id) || resolvedAthletes.has(loser.id)) continue;
    if (winner.actionId > 0 && consumedActions.has(winner.actionId)) continue;

    resolvedAthletes.add(winner.id);
    resolvedAthletes.add(loser.id);
    if (winner.actionId > 0) consumedActions.add(winner.actionId);
    if (loser.actionId > 0) consumedActions.add(loser.actionId);

    winner.actionCommittedHit = true;
    if (winner.actionType === 'brace') {
      winner.actionTimer = Math.max(winner.actionTimer, TUNING.ROCK_ACTIVE * 0.72);
    }

    const dx = loser.x - winner.x;
    const dz = loser.z - winner.z;
    const dist = Math.hypot(dx, dz) || 1;
    const nx = dx / dist;
    const nz = dz / dist;

    // Spill / pull ball cleanly once
    if (
      !ballAlreadySpilledThisTick &&
      (ball.carrierId === loser.id || (outcome.spillBall && ball.carrierId === winner.id))
    ) {
      if (outcome.pullTowardWinner) {
        // Paper -> Rock Wrap pulls ball loose toward Paper's lane!
        const pullX = -nx;
        const pullZ = -nz;
        spillBallFromClash(ball, loser.x, loser.z, pullX, pullZ, TUNING.PAPER_PRESSURE_PULL_SPEED, 2.2);
      } else if (outcome.type === 'pressure') {
        // Rock -> Scissors Shoulder Drive bumps Scissors off the ball, leaving it loose in open space
        spillBallFromClash(ball, loser.x, loser.z, -nz, nx, TUNING.SPILL_IMPULSE * 0.9, 2.8);
      } else {
        spillBallFromClash(ball, loser.x, loser.z, -nz, nx);
      }
      loser.stealCooldown = TUNING.BALL_STEAL_COOLDOWN * 2.2;
      ballAlreadySpilledThisTick = true;
    }

    const wName = FACTION_META[winner.faction].name.toUpperCase();
    const lName = FACTION_META[loser.faction].name.toUpperCase();

    // Clear loser's active action & charge
    loser.actionType = 'none';
    loser.actionPhase = 'none';
    loser.actionTimer = 0;
    loser.actionTargetId = null;
    loser.chargingHoldSec = 0;
    loser.chargeReady = false;
    loser.chargeLockedTargetId = null;
    loser.chargeLockedSkill = null;
    loser.baitedByPaperId = null;
    loser.baitedActionId = 0;

    if (outcome.type === 'pressure') {
      // PRESSURE MOVES NEVER BENCH — create football advantage via bump/pull stagger!
      const isShoulder = outcome.actionType === 'shoulder_drive';
      loser.staggerTimer = Math.max(
        loser.staggerTimer,
        isShoulder ? TUNING.SHOULDER_DRIVE_STAGGER_SEC : TUNING.PAPER_PRESSURE_STAGGER_SEC,
      );
      loser.vx = nx * (isShoulder ? TUNING.SHOULDER_DRIVE_BUMP_SPEED : 6.5);
      loser.vz = nz * (isShoulder ? TUNING.SHOULDER_DRIVE_BUMP_SPEED : 6.5);

      const skillName =
        outcome.actionType && outcome.actionType in MATCHUP_SKILLS
          ? MATCHUP_SKILLS[outcome.actionType as MatchupSkillType].name.toUpperCase()
          : 'PRESSURE';
      emitEvent({
        kind: 'clash_pressure',
        x: outcome.midX,
        z: outcome.midZ,
        faction: winner.faction,
        loserFaction: loser.faction,
        benched: false,
        actionType: outcome.actionType,
        label: `${wName} ${skillName} — BALL LOOSE`,
      });
      continue;
    }

    // Reversal, RPS, or Uncontested Standard Hit
    const keeperProtected =
      loser.role === 'gk' && isInsideGoalCrease(loser.x, loser.z, loser.faction);
    const underBenchCap =
      benchCounts[loser.faction] < TUNING.BENCH_MAX_OUTFIELDERS_PER_TEAM;
    const shouldBench = outcome.benchLoser && !keeperProtected && underBenchCap;

    if (shouldBench) {
      loser.benchedTimer = TUNING.BENCH_DURATION_SEC;
      loser.knockdownTimer = 0;
      loser.vx = 0;
      loser.vz = 0;
      benchCounts[loser.faction] += 1;
    } else {
      loser.knockdownTimer = Math.max(loser.knockdownTimer, TUNING.KNOCKDOWN_SEC);
      loser.vx = nx * 7.5;
      loser.vz = nz * 7.5;
    }

    if (outcome.type === 'reversal') {
      const skillName =
        outcome.actionType && outcome.actionType in MATCHUP_SKILLS
          ? MATCHUP_SKILLS[outcome.actionType as MatchupSkillType].name.toUpperCase()
          : 'REVERSAL';
      emitEvent({
        kind: 'clash_reversal',
        x: outcome.midX,
        z: outcome.midZ,
        faction: winner.faction,
        loserFaction: loser.faction,
        benched: shouldBench,
        actionType: outcome.actionType,
        label: shouldBench
          ? `${wName} ${skillName} REVERSES ${lName} — 10S BENCH`
          : `${wName} ${skillName} REVERSES ${lName}`,
      });
    } else if (outcome.type === 'rps') {
      emitEvent({
        kind: 'clash_rps',
        x: outcome.midX,
        z: outcome.midZ,
        faction: winner.faction,
        loserFaction: loser.faction,
        benched: shouldBench,
        label: shouldBench
          ? `${wName} BEATS ${lName} — 10S BENCH`
          : `${wName} BEATS ${lName}`,
      });
    } else {
      emitEvent({
        kind: 'clash_uncontested',
        x: outcome.midX,
        z: outcome.midZ,
        faction: winner.faction,
        loserFaction: loser.faction,
        benched: false,
      });
    }
  }
}

export function spillBallFromClash(
  ball: BallState,
  x: number,
  z: number,
  dirX: number,
  dirZ: number,
  impulse: number = TUNING.SPILL_IMPULSE,
  upVy: number = TUNING.SPILL_UP_VY,
): void {
  ball.carrierId = null;
  ball.passTargetId = null;
  ball.passLockTimer = 0;
  ball.isGroundPass = false;
  ball.livePassOriginFaction = null;
  ball.livePassOriginAthleteId = null;
  ball.x = x + dirX * 0.85;
  ball.z = z + dirZ * 0.85;
  ball.prevX = ball.x;
  ball.prevZ = ball.z;
  ball.y = Math.max(ball.y, 0.75);
  ball.vx = dirX * impulse;
  ball.vz = dirZ * impulse;
  ball.vy = upVy;
}
