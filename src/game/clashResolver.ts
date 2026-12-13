import { isInsideGoalCrease } from './hexPitch';
import { FACTION_META, TUNING, rpsBeats, type FactionId } from './tuning';
import type { ActionType, AthleteState, BallState, GameEvent } from './types';

export interface ClashOutcome {
  winnerId: string | null;
  loserId: string | null;
  type: 'signature' | 'rps' | 'uncontested' | 'trade';
  benchLoser: boolean;
  pushBothIds?: [string, string];
  spillBall: boolean;
  midX: number;
  midZ: number;
  winnerFaction?: FactionId;
  loserFaction?: FactionId;
  actionType?: ActionType;
}

interface FrozenAthlete {
  id: string;
  faction: FactionId;
  role: AthleteState['role'];
  x: number;
  z: number;
  facingX: number;
  facingZ: number;
  actionType: ActionType;
  actionPhase: AthleteState['actionPhase'];
  actionDirX: number;
  actionDirZ: number;
  actionCommittedHit: boolean;
  actionId: number;
  baitedByPaperId: string | null;
  baitedExpireTimer: number;
  paperBaitTimer: number;
  knockdownTimer: number;
  benchedTimer: number;
  staggerTimer: number;
}

function isOffensiveClashType(t: ActionType): boolean {
  return (
    t === 'standard_clash' ||
    t === 'sig_scissors' ||
    t === 'sig_paper'
  );
}

function getActionReachAndArc(t: ActionType): { reach: number; arcDot: number } {
  switch (t) {
    case 'sig_scissors':
      return { reach: TUNING.SCISSORS_REACH, arcDot: TUNING.SCISSORS_ARC_DOT };
    case 'sig_paper':
      return { reach: TUNING.PAPER_WRAP_REACH, arcDot: TUNING.PAPER_WRAP_ARC_DOT };
    case 'standard_clash':
      return { reach: TUNING.STANDARD_REACH, arcDot: TUNING.STANDARD_ARC_DOT };
    default:
      return { reach: 0, arcDot: 1 };
  }
}

/**
 * Checks whether attacker's active offensive clash lands on defender based on
 * spacing, facing, and timing from the frozen snapshot.
 */
function doesOffensiveClashConnect(attacker: FrozenAthlete, defender: FrozenAthlete): boolean {
  if (!isOffensiveClashType(attacker.actionType)) return false;
  if (attacker.actionPhase !== 'active') return false;
  if (attacker.actionCommittedHit) return false;
  if (defender.benchedTimer > 0 || defender.knockdownTimer > 0) return false;

  const { reach, arcDot } = getActionReachAndArc(attacker.actionType);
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

/**
 * Evaluates whether `subject` meets their faction's Signature Move success condition
 * against `rival` in the frozen snapshot.
 */
function meetsSignatureCondition(
  subject: FrozenAthlete,
  rival: FrozenAthlete,
  subjectHitsRival: boolean,
  rivalHitsSubject: boolean,
): boolean {
  // 1. ROCK — BRACE
  // Wins as signature when Rock is in active Brace (started on release) and a rival's
  // active clash arrives from Rock's front cone. Side and rear approaches bypass Brace.
  if (subject.actionType === 'sig_rock' && subject.actionPhase === 'active') {
    if (!rivalHitsSubject) return false;
    const dx = rival.x - subject.x;
    const dz = rival.z - subject.z;
    const dist = Math.hypot(dx, dz);
    if (dist > TUNING.ROCK_BRACE_RADIUS + TUNING.ATHLETE_RADIUS) return false;
    const dirX = dist > 0.001 ? dx / dist : subject.actionDirX;
    const dirZ = dist > 0.001 ? dz / dist : subject.actionDirZ;
    const frontDot = dirX * subject.actionDirX + dirZ * subject.actionDirZ;
    return frontDot >= TUNING.ROCK_BRACE_FRONT_DOT;
  }

  // 2. SCISSORS — CROSS-CUT
  // Wins as signature when Scissors connects on the rival's flank/side (outside rival's
  // front facing cone) AND lands during the rival's committed move (windup/active) or recovery.
  if (subject.actionType === 'sig_scissors' && subject.actionPhase === 'active' && subjectHitsRival) {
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

    // Use rival's committed action facing if mid-action, otherwise current facing
    const rivalFaceX = rival.actionType !== 'none' ? rival.actionDirX : rival.facingX;
    const rivalFaceZ = rival.actionType !== 'none' ? rival.actionDirZ : rival.facingZ;

    // A defender who tracks and turns to face Scissors directly denies the flank!
    const frontDot = toScissorsX * rivalFaceX + toScissorsZ * rivalFaceZ;
    return frontDot < TUNING.SCISSORS_FLANK_MAX_FRONT_DOT;
  }

  // 3. PAPER — FOLD & WRAP
  // Wins as signature when Paper has made the incoming clash miss (rival is baited /
  // missed near Paper) AND Paper's wrap connects before that same rival has recovered.
  if (subject.actionType === 'sig_paper' && subject.actionPhase === 'active' && subjectHitsRival) {
    const rivalStillUnrecovered =
      rival.actionType !== 'none' &&
      !rival.actionCommittedHit &&
      (rival.actionPhase === 'recovery' ||
        (rival.actionPhase === 'active' && !rivalHitsSubject));
    const baitedThisRival =
      rival.baitedByPaperId === subject.id && rival.baitedExpireTimer > 0;
    return baitedThisRival && rivalStillUnrecovered;
  }

  return false;
}

/**
 * Pure simultaneous snapshot clash resolution.
 * Evaluates all interactions from a single immutable snapshot so input order,
 * faction order, and frame rate NEVER decide who wins.
 */
export function resolveClashesFromSnapshot(
  athletes: AthleteState[],
  ball: BallState,
  restartProtectedFaction: FactionId | null,
  restartCenterX: number,
  restartCenterZ: number,
): ClashOutcome[] {
  // Freeze snapshot
  const frozen: FrozenAthlete[] = athletes.map((a) => ({
    id: a.id,
    faction: a.faction,
    role: a.role,
    x: a.x,
    z: a.z,
    facingX: a.facingX,
    facingZ: a.facingZ,
    actionType: a.actionType,
    actionPhase: a.actionPhase,
    actionDirX: a.actionDirX,
    actionDirZ: a.actionDirZ,
    actionCommittedHit: a.actionCommittedHit,
    actionId: a.actionId,
    baitedByPaperId: a.baitedByPaperId,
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

      // Skip if either athlete is protected inside the restart zone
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

      // A clash must land near the ball (or directly involve the ball carrier)
      const nearBall =
        ball.carrierId === A.id ||
        ball.carrierId === B.id ||
        Math.hypot(A.x - ball.x, A.z - ball.z) <= TUNING.CLASH_BALL_PROXIMITY ||
        Math.hypot(B.x - ball.x, B.z - ball.z) <= TUNING.CLASH_BALL_PROXIMITY;
      if (!nearBall) continue;

      // Symmetrically evaluate Step 1: spacing, facing, timing
      const hitA = doesOffensiveClashConnect(A, B);
      const hitB = doesOffensiveClashConnect(B, A);

      // Symmetrically evaluate Step 2: signature move success conditions
      const sigWinA = meetsSignatureCondition(A, B, hitA, hitB);
      const sigWinB = meetsSignatureCondition(B, A, hitB, hitA);

      if (!hitA && !hitB && !sigWinA && !sigWinB) continue;

      const midX = (A.x + B.x) * 0.5;
      const midZ = (A.z + B.z) * 0.5;
      const involvesCarrier = ball.carrierId === A.id || ball.carrierId === B.id;

      // ORDER 2: Signature Move Resolution
      if (sigWinA && sigWinB) {
        // Both meet signature conditions in the same exchange -> push apart & ball spills
        outcomes.push({
          winnerId: null,
          loserId: null,
          type: 'trade',
          benchLoser: false,
          pushBothIds: [A.id, B.id],
          spillBall: involvesCarrier,
          midX,
          midZ,
        });
        continue;
      }

      if (sigWinA && !sigWinB) {
        outcomes.push({
          winnerId: A.id,
          loserId: B.id,
          type: 'signature',
          benchLoser: true,
          spillBall: involvesCarrier,
          midX,
          midZ,
          winnerFaction: A.faction,
          loserFaction: B.faction,
          actionType: A.actionType,
        });
        continue;
      }

      if (sigWinB && !sigWinA) {
        outcomes.push({
          winnerId: B.id,
          loserId: A.id,
          type: 'signature',
          benchLoser: true,
          spillBall: involvesCarrier,
          midX,
          midZ,
          winnerFaction: B.faction,
          loserFaction: A.faction,
          actionType: B.actionType,
        });
        continue;
      }

      // ORDER 1 (Uncontested hit): Only one athlete lands a clean hit
      if (hitA && !hitB) {
        outcomes.push({
          winnerId: A.id,
          loserId: B.id,
          type: 'uncontested',
          benchLoser: false, // clear uncontested hit knocks down & spills ball
          spillBall: ball.carrierId === B.id,
          midX,
          midZ,
          winnerFaction: A.faction,
          loserFaction: B.faction,
          actionType: A.actionType,
        });
        continue;
      }

      if (hitB && !hitA) {
        outcomes.push({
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
        });
        continue;
      }

      // ORDER 3 (Even Frontal Clash): Both hits connect in the same clash window -> Classic RPS cycle!
      if (hitA && hitB) {
        const aWins = rpsBeats(A.faction, B.faction);
        const winner = aWins ? A : B;
        const loser = aWins ? B : A;
        outcomes.push({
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
        });
      }
    }
  }

  return outcomes;
}

/**
 * Applies resolved clash outcomes simultaneously to live state, enforcing:
 * - Max 2 benched outfielders per team
 * - Goalkeeper bench immunity inside their goal crease
 * - Ball spilling toward open space for any faction (including 3rd faction!) to collect
 */
export function applyClashOutcomes(
  outcomes: ClashOutcome[],
  athletesById: Map<string, AthleteState>,
  benchCounts: Record<FactionId, number>,
  ball: BallState,
  emitEvent: (ev: Omit<GameEvent, 'id'>) => void,
): void {
  if (outcomes.length === 0) return;

  for (const outcome of outcomes) {
    if (outcome.type === 'trade' && outcome.pushBothIds) {
      const a = athletesById.get(outcome.pushBothIds[0]);
      const b = athletesById.get(outcome.pushBothIds[1]);
      if (a && b) {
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

        if (outcome.spillBall && (ball.carrierId === a.id || ball.carrierId === b.id)) {
          spillBallFromClash(ball, outcome.midX, outcome.midZ, -nz, nx);
        }
        emitEvent({
          kind: 'clash_trade',
          x: outcome.midX,
          z: outcome.midZ,
          label: 'SIGNATURE TRADE — BALL SPILLED',
        });
      }
      continue;
    }

    if (!outcome.winnerId || !outcome.loserId) continue;
    const winner = athletesById.get(outcome.winnerId);
    const loser = athletesById.get(outcome.loserId);
    if (!winner || !loser) continue;

    winner.actionCommittedHit = true;
    // If Rock Brace countered, mark brace hit and briefly settle cleanly
    if (winner.actionType === 'sig_rock') {
      winner.actionTimer = Math.max(winner.actionTimer, TUNING.ROCK_ACTIVE * 0.7);
    }

    // Spill ball if loser (or winner in rare edge) carried it
    if (ball.carrierId === loser.id || (outcome.spillBall && ball.carrierId === winner.id)) {
      const dx = loser.x - winner.x;
      const dz = loser.z - winner.z;
      const dist = Math.hypot(dx, dz) || 1;
      // Pop ball slightly perpendicular/loose so 3rd faction or winner can contest immediately
      spillBallFromClash(ball, loser.x, loser.z, -dz / dist, dx / dist);
      loser.stealCooldown = TUNING.BALL_STEAL_COOLDOWN * 2;
    }

    // Determine benching vs knockdown
    const keeperProtected =
      loser.role === 'gk' && isInsideGoalCrease(loser.x, loser.z, loser.faction);
    const underBenchCap =
      benchCounts[loser.faction] < TUNING.BENCH_MAX_OUTFIELDERS_PER_TEAM;
    const shouldBench = outcome.benchLoser && !keeperProtected && underBenchCap;

    // Reset loser's action & apply impact
    loser.actionType = 'none';
    loser.actionPhase = 'none';
    loser.actionTimer = 0;
    loser.chargingHoldSec = 0;
    loser.chargeReady = false;
    loser.baitedByPaperId = null;

    if (shouldBench) {
      loser.benchedTimer = TUNING.BENCH_DURATION_SEC;
      loser.knockdownTimer = 0;
      loser.vx = 0;
      loser.vz = 0;
      benchCounts[loser.faction] += 1;
    } else {
      loser.knockdownTimer = Math.max(loser.knockdownTimer, TUNING.KNOCKDOWN_SEC);
      const dx = loser.x - winner.x;
      const dz = loser.z - winner.z;
      const dist = Math.hypot(dx, dz) || 1;
      loser.vx = (dx / dist) * 7.5;
      loser.vz = (dz / dist) * 7.5;
    }

    const wName = FACTION_META[winner.faction].name.toUpperCase();
    const lName = FACTION_META[loser.faction].name.toUpperCase();
    const sigName = FACTION_META[winner.faction].signatureName.toUpperCase();

    if (outcome.type === 'signature') {
      emitEvent({
        kind: 'clash_signature',
        x: outcome.midX,
        z: outcome.midZ,
        faction: winner.faction,
        loserFaction: loser.faction,
        benched: shouldBench,
        actionType: outcome.actionType,
        label: shouldBench
          ? `${wName} ${sigName} COUNTERS ${lName} — 10S BENCH`
          : `${wName} ${sigName} COUNTERS ${lName}`,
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
): void {
  ball.carrierId = null;
  ball.passTargetId = null;
  ball.passLockTimer = 0;
  ball.x = x + dirX * 0.85;
  ball.z = z + dirZ * 0.85;
  ball.y = Math.max(ball.y, 0.75);
  ball.vx = dirX * TUNING.SPILL_IMPULSE;
  ball.vz = dirZ * TUNING.SPILL_IMPULSE;
  ball.vy = TUNING.SPILL_UP_VY;
}
