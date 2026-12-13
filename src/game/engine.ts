import { applyClashOutcomes, resolveClashesFromSnapshot } from './clashResolver';
import {
  buildFactionFormation,
  clampInsideHexPitch,
  getAimedRivalGoal,
  getBenchSlotPosition,
  getGoalCenter,
  getGoalEdge,
  getRestartAnchor,
  resolveBallPitchCollision,
} from './hexPitch';
import {
  FACTIONS,
  FACTION_META,
  MATCHUP_SKILLS,
  TUNING,
  getMatchupSkill,
  rpsBeats,
  type FactionId,
  type MatchupSkillType,
} from './tuning';
import type {
  ActionType,
  AthleteState,
  BallState,
  GameEvent,
  ManagerInput,
  ManagerState,
  MatchPhase,
  MatchSnapshot,
} from './types';

export interface EngineOptions {
  humanFactions: FactionId[];
  seed?: number;
}

export function createEmptyInput(): ManagerInput {
  return {
    moveX: 0,
    moveZ: 0,
    action1Pressed: false,
    action2Down: false,
    switchPressed: false,
    cancelCharge: false,
  };
}

function pointToSegmentDistSq(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number,
): number {
  const abx = bx - ax;
  const abz = bz - az;
  const abLenSq = abx * abx + abz * abz;
  if (abLenSq < 1e-6) {
    const dx = px - ax;
    const dz = pz - az;
    return dx * dx + dz * dz;
  }
  const t = Math.max(0, Math.min(1, ((px - ax) * abx + (pz - az) * abz) / abLenSq));
  const cx = ax + abx * t;
  const cz = az + abz * t;
  const dx = px - cx;
  const dz = pz - cz;
  return dx * dx + dz * dz;
}

export class MatchEngine {
  public tick = 0;
  public phase: MatchPhase = 'kickoff';
  public phaseTimer: number = TUNING.KICKOFF_HOLD_SEC;
  public clockSec: number = TUNING.MATCH_DURATION_SEC;
  public scores: Record<FactionId, number> = { rock: 0, paper: 0, scissors: 0 };
  public benchCounts: Record<FactionId, number> = { rock: 0, paper: 0, scissors: 0 };
  public restartFaction: FactionId | null = null;
  public restartProtectionTimer = 0;
  public restartCenterX = 0;
  public restartCenterZ = 0;
  public lastGoalScorer: FactionId | null = null;
  public lastGoalConceder: FactionId | null = null;
  public winners: FactionId[] = [];

  public athletes: AthleteState[] = [];
  public athletesById = new Map<string, AthleteState>();
  public ball: BallState;
  public managers: Record<FactionId, ManagerState>;

  private eventSeq = 1;
  private actionSeq = 1;
  private pendingEvents: GameEvent[] = [];
  private humanFactions: Set<FactionId>;
  private initialSeed: number;
  private prngState = 1337;

  constructor(options: EngineOptions) {
    this.humanFactions = new Set(options.humanFactions);
    this.initialSeed = options.seed ?? 1337;
    this.prngState = this.initialSeed;
    this.ball = this.createInitialBall();
    this.managers = this.createInitialManagers();
    this.resetMatch(options.humanFactions, this.initialSeed);
  }

  private rand(): number {
    this.prngState = (this.prngState * 1664525 + 1013904223) >>> 0;
    return this.prngState / 4294967296;
  }

  private createInitialBall(): BallState {
    return {
      x: 0,
      y: TUNING.BALL_RADIUS,
      z: 0,
      prevX: 0,
      prevZ: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      carrierId: null,
      lastTouchFaction: null,
      lastTouchAthleteId: null,
      passTargetId: null,
      passLockTimer: 0,
      isGroundPass: false,
      livePassOriginFaction: null,
      livePassOriginAthleteId: null,
      lastWallHitEdge: -1,
      lastWallHitTimer: 0,
    };
  }

  private createInitialManagers(): Record<FactionId, ManagerState> {
    const out = {} as Record<FactionId, ManagerState>;
    for (const f of FACTIONS) {
      const edge = getGoalEdge(f);
      out[f] = {
        faction: f,
        isHuman: this.humanFactions.has(f),
        selectedAthleteId: `${f}_9`,
        aimX: -edge.outNormalX,
        aimZ: -edge.outNormalZ,
        aimedGoalFaction: null,
        prevAction2Down: false,
        holdDuration: 0,
        holdStartedWithoutBall: false,
        lockedTargetId: null,
        lockedSkill: null,
        chargeCancelled: false,
        chargeCancelReason: null,
        aiReactionTimer: 0,
        aiSignatureCooldown: 1.2,
        aiPassTimer: 0.25,
        aiPendingClashDelay: -1,
        aiDesiredSkill: null,
        aiIntent: 'none',
        aiTargetId: null,
        aiChaserId: `${f}_9`,
        aiChaserCommitTimer: 0,
        aiCoverId: null,
        aiSupportOutletId: null,
        aiFarRunnerId: null,
        aiAttackGoal: null,
        aiAttackGoalTimer: 0,
        aiDecisionTimer: 0,
        aiPossessionAge: 0,
        aiPokeCooldown: 0,
        aiClashCooldown: 0,
      };
    }
    return out;
  }

  public setHumanFactions(humanFactions: FactionId[]): void {
    this.humanFactions = new Set(humanFactions);
    for (const f of FACTIONS) {
      this.managers[f].isHuman = this.humanFactions.has(f);
    }
  }

  public resetMatch(humanFactions?: FactionId[], seed?: number): void {
    if (humanFactions) {
      this.humanFactions = new Set(humanFactions);
    }
    if (seed !== undefined) {
      this.initialSeed = seed;
    }
    this.prngState = this.initialSeed;
    this.tick = 0;
    this.phase = 'kickoff';
    this.phaseTimer = TUNING.KICKOFF_HOLD_SEC;
    this.clockSec = TUNING.MATCH_DURATION_SEC;
    this.scores = { rock: 0, paper: 0, scissors: 0 };
    this.benchCounts = { rock: 0, paper: 0, scissors: 0 };
    this.restartFaction = null;
    this.restartProtectionTimer = 0;
    this.restartCenterX = 0;
    this.restartCenterZ = 0;
    this.lastGoalScorer = null;
    this.lastGoalConceder = null;
    this.winners = [];
    this.pendingEvents = [];

    this.athletes = [];
    this.athletesById.clear();

    for (const f of FACTIONS) {
      const formation = buildFactionFormation(f);
      const edge = getGoalEdge(f);
      const inX = -edge.outNormalX;
      const inZ = -edge.outNormalZ;

      for (const slot of formation) {
        const athlete: AthleteState = {
          id: `${f}_${slot.squadIndex}`,
          faction: f,
          squadIndex: slot.squadIndex,
          role: slot.role,
          x: slot.x,
          z: slot.z,
          vx: 0,
          vz: 0,
          facingX: inX,
          facingZ: inZ,
          homeX: slot.x,
          homeZ: slot.z,
          actionType: 'none',
          actionPhase: 'none',
          actionTimer: 0,
          actionDirX: inX,
          actionDirZ: inZ,
          actionTargetId: null,
          actionCommittedHit: false,
          actionId: 0,
          chargingHoldSec: 0,
          chargeReady: false,
          chargeLockedTargetId: null,
          chargeLockedSkill: null,
          chargeCancelledTimer: 0,
          paperEvadeTimer: 0,
          paperEvadeCooldown: 0,
          paperEvadeDirX: 0,
          paperEvadeDirZ: 0,
          paperBaitTimer: 0,
          baitedByPaperId: null,
          baitedActionId: 0,
          baitedExpireTimer: 0,
          knockdownTimer: 0,
          staggerTimer: 0,
          benchedTimer: 0,
          stealCooldown: 0,
          stridePhase: slot.squadIndex * 0.7,
        };
        this.athletes.push(athlete);
        this.athletesById.set(athlete.id, athlete);
      }
    }

    this.ball = this.createInitialBall();
    this.managers = this.createInitialManagers();

    this.emitEvent({
      kind: 'announcement',
      x: 0,
      z: 0,
      label: 'Welcome to the Tesseract',
    });
  }

  public emitEvent(ev: Omit<GameEvent, 'id'>): void {
    this.pendingEvents.push({
      id: this.eventSeq++,
      ...ev,
    });
  }

  public consumeEvents(): GameEvent[] {
    const out = this.pendingEvents;
    this.pendingEvents = [];
    return out;
  }

  public getSnapshot(includeAndClearEvents = false): MatchSnapshot {
    const events = includeAndClearEvents ? this.consumeEvents() : [...this.pendingEvents];
    return {
      tick: this.tick,
      phase: this.phase,
      phaseTimer: this.phaseTimer,
      clockSec: this.clockSec,
      scores: { ...this.scores },
      benchCounts: { ...this.benchCounts },
      restartFaction: this.restartFaction,
      restartProtectionTimer: this.restartProtectionTimer,
      restartCenterX: this.restartCenterX,
      restartCenterZ: this.restartCenterZ,
      lastGoalScorer: this.lastGoalScorer,
      lastGoalConceder: this.lastGoalConceder,
      winners: [...this.winners],
      athletes: this.athletes.map((a) => ({ ...a })),
      ball: { ...this.ball },
      managers: {
        rock: { ...this.managers.rock },
        paper: { ...this.managers.paper },
        scissors: { ...this.managers.scissors },
      },
      events,
    };
  }

  public step(dt: number, humanInputs: Partial<Record<FactionId, ManagerInput>>): void {
    this.tick++;

    if (this.ball.lastWallHitTimer > 0) {
      this.ball.lastWallHitTimer = Math.max(0, this.ball.lastWallHitTimer - dt);
    }

    if (this.phase === 'finished') {
      return;
    }

    if (this.phase === 'kickoff') {
      this.phaseTimer -= dt;
      if (this.phaseTimer <= 0) {
        this.phase = 'playing';
        this.phaseTimer = 0;
      }
      return;
    }

    if (this.phase === 'goal_celebration') {
      this.phaseTimer -= dt;
      this.updateBallPhysics(dt, false);
      if (this.phaseTimer <= 0) {
        this.setupConcedingRestart(this.lastGoalConceder ?? 'rock');
        this.phase = 'playing';
        this.phaseTimer = 0;
      }
      return;
    }

    // Active play: decrement 3-minute clock
    this.clockSec = Math.max(0, this.clockSec - dt);
    if (this.clockSec <= 0) {
      this.finishMatch();
      return;
    }

    // Update restart protection timer
    if (this.restartProtectionTimer > 0) {
      this.restartProtectionTimer = Math.max(0, this.restartProtectionTimer - dt);
      if (this.restartProtectionTimer === 0) {
        this.restartFaction = null;
      }
    }

    this.updateBenchTimers(dt);

    // Ensure every manager controls an available outfielder
    for (const f of FACTIONS) {
      const m = this.managers[f];
      const sel = this.athletesById.get(m.selectedAthleteId);
      if (!sel || sel.benchedTimer > 0 || sel.role === 'gk') {
        const best = this.findBestOutfielderForBall(f, null);
        if (best) {
          this.clearManagerCharge(m, sel ?? null);
          m.selectedAthleteId = best.id;
        }
      }
    }

    // Update team-wide tactical assignments (primary contester with commit window, cover, support outlet, far runner)
    for (const f of FACTIONS) {
      this.updateTeamTacticalAssignments(f, dt);
    }

    // Gather manager inputs (human or AI manager using the exact same input contract!)
    const activeInputs: Record<FactionId, ManagerInput> = {
      rock: createEmptyInput(),
      paper: createEmptyInput(),
      scissors: createEmptyInput(),
    };

    for (const f of FACTIONS) {
      const m = this.managers[f];
      if (m.isHuman) {
        const inp = humanInputs[f];
        if (inp) activeInputs[f] = inp;
      } else {
        activeInputs[f] = this.computeAIManagerInput(f, dt);
      }
    }

    // Process switches, aim updates, target locks, and action triggers
    for (const f of FACTIONS) {
      this.processManagerControls(f, activeInputs[f], dt);
    }

    // Advance all 33 athletes' movement & committed action state machines
    for (const athlete of this.athletes) {
      if (athlete.benchedTimer > 0) {
        this.positionBenchedAthlete(athlete);
        continue;
      }
      const m = this.managers[athlete.faction];
      const isSelected = m.selectedAthleteId === athlete.id;
      if (isSelected) {
        this.updateControlledAthlete(athlete, activeInputs[athlete.faction], m, dt);
      } else if (athlete.role === 'gk') {
        this.updateGoalkeeperAI(athlete, dt);
      } else {
        this.updateTeammateAI(athlete, dt);
      }
    }

    // Guided collision separation (prevents Paper passing through Rock or walls!)
    this.resolveAthleteSeparation();
    this.enforceRestartZonePerimeter();

    // Update Paper bait tracking tied to a specific missed attack ID!
    this.updatePaperBaitTracking();

    // Resolve Pokes (any faction steals exposed ball)
    this.resolvePokes();

    // Resolve Clashes simultaneously from single frozen snapshot
    const clashOutcomes = resolveClashesFromSnapshot(
      this.athletes,
      this.ball,
      this.restartProtectionTimer > 0 ? this.restartFaction : null,
      this.restartCenterX,
      this.restartCenterZ,
    );
    applyClashOutcomes(clashOutcomes, this.athletesById, this.benchCounts, this.ball, (ev) =>
      this.emitEvent(ev),
    );

    // Auto-switch any manager whose selected athlete just got benched
    for (const f of FACTIONS) {
      const m = this.managers[f];
      const sel = this.athletesById.get(m.selectedAthleteId);
      if (!sel || sel.benchedTimer > 0) {
        const next = this.findBestOutfielderForBall(f, sel?.id ?? null);
        if (next) {
          this.clearManagerCharge(m, sel ?? null);
          m.selectedAthleteId = next.id;
        }
      }
    }

    // Update ball physics (saves prevX/prevZ before integration & resolves Cut the Lane before pickup)
    this.updateBallPhysics(dt, true);

    // Check if protected restart carrier left the restart area
    if (this.restartProtectionTimer > 0 && this.restartFaction) {
      const distBall = Math.hypot(
        this.ball.x - this.restartCenterX,
        this.ball.z - this.restartCenterZ,
      );
      if (distBall > TUNING.RESTART_ZONE_RADIUS) {
        this.clearRestartProtection();
      }
    }

    // Update aimed rival goal highlight
    for (const f of FACTIONS) {
      const m = this.managers[f];
      const sel = this.athletesById.get(m.selectedAthleteId);
      if (sel && this.ball.carrierId === sel.id) {
        m.aimedGoalFaction = getAimedRivalGoal(f, sel.x, sel.z, m.aimX, m.aimZ);
      } else {
        m.aimedGoalFaction = null;
      }
    }
  }

  private clearManagerCharge(m: ManagerState, athlete: AthleteState | null): void {
    m.holdDuration = 0;
    m.holdStartedWithoutBall = false;
    m.lockedTargetId = null;
    m.lockedSkill = null;
    m.chargeCancelled = false;
    m.chargeCancelReason = null;
    if (m.aiIntent === 'charge_skill' || m.aiIntent === 'release_skill' || m.aiIntent === 'cancel_charge') {
      m.aiIntent = 'none';
    }
    m.aiDesiredSkill = null;
    if (athlete) {
      athlete.chargingHoldSec = 0;
      athlete.chargeReady = false;
      athlete.chargeLockedTargetId = null;
      athlete.chargeLockedSkill = null;
    }
  }

  /**
   * Checks whether a locked rival is still eligible and available during a charge.
   */
  private isTargetAvailableForLock(
    attacker: AthleteState,
    rival: AthleteState | undefined,
    maxDist: number,
  ): rival is AthleteState {
    if (!rival) return false;
    if (rival.faction === attacker.faction) return false;
    if (rival.benchedTimer > 0 || rival.knockdownTimer > 0) return false;

    // Respect restart protection
    if (
      this.restartProtectionTimer > 0 &&
      this.restartFaction === rival.faction &&
      Math.hypot(rival.x - this.restartCenterX, rival.z - this.restartCenterZ) <=
        TUNING.RESTART_ZONE_RADIUS
    ) {
      return false;
    }

    const distAtt = Math.hypot(rival.x - attacker.x, rival.z - attacker.z);
    if (distAtt > maxDist) return false;

    const nearBall =
      this.ball.carrierId === rival.id ||
      this.ball.livePassOriginAthleteId === rival.id ||
      Math.hypot(rival.x - this.ball.x, rival.z - this.ball.z) <= TUNING.LOCK_TARGET_BALL_PROXIMITY;

    return nearBall;
  }

  /**
   * Finds the eligible rival the player is aiming at near the ball when starting a charge.
   */
  public findEligibleLockTarget(
    attacker: AthleteState,
    aimX: number,
    aimZ: number,
  ): AthleteState | null {
    const aLen = Math.hypot(aimX, aimZ) || 1;
    const ax = aimX / aLen;
    const az = aimZ / aLen;

    let best: AthleteState | null = null;
    let bestScore = -Infinity;

    for (const rival of this.athletes) {
      if (!this.isTargetAvailableForLock(attacker, rival, TUNING.LOCK_TARGET_MAX_DIST)) {
        continue;
      }
      const dx = rival.x - attacker.x;
      const dz = rival.z - attacker.z;
      const dist = Math.hypot(dx, dz);
      const dot = dist > 0.001 ? (dx / dist) * ax + (dz / dist) * az : 1;
      if (dot < TUNING.LOCK_TARGET_AIM_DOT) continue;

      const ballDist = Math.hypot(rival.x - this.ball.x, rival.z - this.ball.z);
      const carrierBonus =
        this.ball.carrierId === rival.id || this.ball.livePassOriginAthleteId === rival.id ? 0.55 : 0;
      const score = dot * 2.4 - dist * 0.055 - ballDist * 0.03 + carrierBonus;
      if (score > bestScore) {
        bestScore = score;
        best = rival;
      }
    }

    return best;
  }

  private finishMatch(): void {
    this.phase = 'finished';
    this.phaseTimer = 0;
    const maxScore = Math.max(this.scores.rock, this.scores.paper, this.scores.scissors);
    this.winners = FACTIONS.filter((f) => this.scores[f] === maxScore);
    const label =
      this.winners.length === 1
        ? `${FACTION_META[this.winners[0]].name.toUpperCase()} WINS THE TESSERACT`
        : `${this.winners.map((w) => FACTION_META[w].name.toUpperCase()).join(' & ')} SHARE VICTORY`;
    this.emitEvent({
      kind: 'announcement',
      x: 0,
      z: 0,
      label,
    });
  }

  private updateBenchTimers(dt: number): void {
    const counts: Record<FactionId, number> = { rock: 0, paper: 0, scissors: 0 };
    for (const a of this.athletes) {
      if (a.benchedTimer > 0) {
        a.benchedTimer = Math.max(0, a.benchedTimer - dt);
        if (a.benchedTimer === 0) {
          const clamped = clampInsideHexPitch(a.homeX, a.homeZ, TUNING.ATHLETE_RADIUS + 1.5);
          a.x = clamped.x;
          a.z = clamped.z;
          a.vx = 0;
          a.vz = 0;
          a.knockdownTimer = 0;
          a.staggerTimer = 0;
          a.actionType = 'none';
          a.actionPhase = 'none';
          a.actionTargetId = null;
        } else {
          counts[a.faction]++;
        }
      }
    }
    this.benchCounts = counts;
  }

  private positionBenchedAthlete(a: AthleteState): void {
    const benchedSameTeam = this.athletes
      .filter((x) => x.faction === a.faction && x.benchedTimer > 0)
      .sort((x, y) => x.squadIndex - y.squadIndex);
    const slotIdx = Math.max(0, benchedSameTeam.findIndex((x) => x.id === a.id));
    const pos = getBenchSlotPosition(a.faction, slotIdx % 2);
    a.x = pos.x;
    a.z = pos.z;
    a.vx = 0;
    a.vz = 0;
    const edge = getGoalEdge(a.faction);
    a.facingX = -edge.outNormalX;
    a.facingZ = -edge.outNormalZ;
  }

  private getAthleteAvailabilityPenaltySec(a: AthleteState): number {
    if (a.knockdownTimer > 0) return a.knockdownTimer + 0.85;
    if (a.staggerTimer > 0) return a.staggerTimer + 0.35;
    if (a.actionPhase !== 'none') {
      const dur = this.getPhaseDurations(a.actionType);
      if (a.actionPhase === 'recovery') {
        return Math.max(0.08, dur.recovery - a.actionTimer);
      }
      if (a.actionPhase === 'active') {
        return Math.max(0.1, dur.active - a.actionTimer + dur.recovery * 0.75);
      }
      return Math.max(0.12, dur.windup - a.actionTimer + dur.active + dur.recovery * 0.75);
    }
    return 0;
  }

  public getRemainingActionWindow(a: AthleteState): {
    remainingCommitted: number;
    remainingRecovery: number;
    totalRemaining: number;
  } {
    if (a.actionType === 'none' || a.actionPhase === 'none') {
      return { remainingCommitted: 0, remainingRecovery: 0, totalRemaining: 0 };
    }
    const dur = this.getPhaseDurations(a.actionType);
    if (a.actionPhase === 'windup') {
      const remW = Math.max(0, dur.windup - a.actionTimer);
      return {
        remainingCommitted: remW + dur.active,
        remainingRecovery: dur.recovery,
        totalRemaining: remW + dur.active + dur.recovery,
      };
    }
    if (a.actionPhase === 'active') {
      const remA = Math.max(0, dur.active - a.actionTimer);
      return {
        remainingCommitted: remA,
        remainingRecovery: dur.recovery,
        totalRemaining: remA + dur.recovery,
      };
    }
    const remR = Math.max(0, dur.recovery - a.actionTimer);
    return {
      remainingCommitted: 0,
      remainingRecovery: remR,
      totalRemaining: remR,
    };
  }

  public predictLooseBallIntercept(athlete: AthleteState): {
    x: number;
    z: number;
    arrivalTime: number;
    reachable: boolean;
  } {
    const speed = TUNING.OUTFIELD_SPEED;
    const availPenalty = this.getAthleteAvailabilityPenaltySec(athlete);
    const ballSpeed = Math.hypot(this.ball.vx, this.ball.vz);

    if (ballSpeed < TUNING.AI_SLOW_BALL_SPEED && this.ball.y <= TUNING.BALL_PICKUP_HEIGHT_MAX) {
      const dist = Math.hypot(this.ball.x - athlete.x, this.ball.z - athlete.z);
      return {
        x: this.ball.x,
        z: this.ball.z,
        arrivalTime: availPenalty + dist / speed,
        reachable: true,
      };
    }

    const sim = {
      x: this.ball.x,
      y: this.ball.y,
      z: this.ball.z,
      vx: this.ball.vx,
      vy: this.ball.vy,
      vz: this.ball.vz,
    };

    const dtSim = TUNING.AI_LOOSE_BALL_SIM_STEP;
    const steps = Math.ceil(TUNING.AI_LOOSE_BALL_HORIZON_SEC / dtSim);
    let bestFallbackX = sim.x;
    let bestFallbackZ = sim.z;
    let bestFallbackTime = availPenalty + Math.hypot(sim.x - athlete.x, sim.z - athlete.z) / speed;
    let bestMargin = Infinity;

    for (let i = 1; i <= steps; i++) {
      const t = i * dtSim;
      sim.x += sim.vx * dtSim;
      sim.z += sim.vz * dtSim;
      sim.y += sim.vy * dtSim;

      if (sim.y > TUNING.BALL_RADIUS) {
        sim.vy -= TUNING.BALL_GRAVITY * dtSim;
      }
      if (sim.y <= TUNING.BALL_RADIUS) {
        sim.y = TUNING.BALL_RADIUS;
        sim.vy = sim.vy < -1.5 ? -sim.vy * TUNING.BALL_GROUND_BOUNCE : 0;
        const drag = Math.exp(-TUNING.BALL_GROUND_FRICTION * dtSim);
        sim.vx *= drag;
        sim.vz *= drag;
      } else {
        const airDrag = Math.exp(-0.35 * dtSim);
        sim.vx *= airDrag;
        sim.vz *= airDrag;
      }

      const col = resolveBallPitchCollision(sim);
      if (col.scoredGoalFaction !== null) break;

      if (sim.y <= TUNING.BALL_PICKUP_HEIGHT_MAX) {
        const dist = Math.hypot(sim.x - athlete.x, sim.z - athlete.z);
        const effDist = Math.max(0, dist - TUNING.BALL_PICKUP_RADIUS * 0.78);
        const athleteT = availPenalty + effDist / speed;
        if (athleteT <= t) {
          return {
            x: sim.x,
            z: sim.z,
            arrivalTime: t,
            reachable: true,
          };
        }
        const margin = athleteT - t;
        if (margin < bestMargin) {
          bestMargin = margin;
          bestFallbackX = sim.x;
          bestFallbackZ = sim.z;
          bestFallbackTime = athleteT;
        }
      }
    }

    return {
      x: bestFallbackX,
      z: bestFallbackZ,
      arrivalTime: bestFallbackTime,
      reachable: false,
    };
  }

  public findBestOutfielderForBall(faction: FactionId, excludeId: string | null): AthleteState | null {
    let best: AthleteState | null = null;
    let bestTime = Infinity;
    const isLoose = this.ball.carrierId === null;

    for (const a of this.athletes) {
      if (a.faction !== faction || a.role === 'gk' || a.benchedTimer > 0) continue;
      if (excludeId && a.id === excludeId) continue;

      let arrivalTime: number;
      if (isLoose) {
        arrivalTime = this.predictLooseBallIntercept(a).arrivalTime;
      } else {
        const dist = Math.hypot(a.x - this.ball.x, a.z - this.ball.z);
        arrivalTime = this.getAthleteAvailabilityPenaltySec(a) + dist / TUNING.OUTFIELD_SPEED;
      }
      if (arrivalTime < bestTime) {
        bestTime = arrivalTime;
        best = a;
      }
    }

    if (!best && excludeId) {
      return this.findBestOutfielderForBall(faction, null);
    }
    return best;
  }

  private processManagerControls(faction: FactionId, input: ManagerInput, dt: number): void {
    const m = this.managers[faction];
    let sel = this.athletesById.get(m.selectedAthleteId);
    if (!sel || sel.benchedTimer > 0) return;

    // 1. Update screen-anchored aim direction (keep last aim when stopped!)
    const moveMag = Math.hypot(input.moveX, input.moveZ);
    if (moveMag > 0.14) {
      m.aimX = input.moveX / moveMag;
      m.aimZ = input.moveZ / moveMag;
    }

    // 2. Switch button (Q): cancels any active charge cleanly, preserves old athlete's recovery!
    if (input.switchPressed) {
      const candidate = this.findBestOutfielderForBall(
        faction,
        this.ball.carrierId === sel.id ? null : sel.id,
      );
      if (candidate && candidate.id !== sel.id) {
        this.clearManagerCharge(m, sel);
        m.selectedAthleteId = candidate.id;
        sel = candidate;
      }
    }

    const hasBall = this.ball.carrierId === sel.id;
    const canAct =
      sel.actionPhase === 'none' &&
      sel.knockdownTimer <= 0 &&
      sel.staggerTimer <= 0 &&
      sel.benchedTimer <= 0;

    // 3. Action 1 (J): Pass with ball, Poke without ball
    if (input.action1Pressed && canAct) {
      if (hasBall) {
        this.executePass(sel, m.aimX, m.aimZ);
      } else {
        this.clearManagerCharge(m, sel);
        this.triggerAthleteAction(sel, 'poke', m.aimX, m.aimZ, null);
      }
    }

    // 4. Action 2 (K): Shoot w/ ball; without ball -> tap=Standard Clash, hold+release=Matchup Skill
    const action2JustPressed = input.action2Down && !m.prevAction2Down;
    const action2JustReleased = !input.action2Down && m.prevAction2Down;

    if (hasBall) {
      // Gaining the ball cancels any charge!
      if (m.holdStartedWithoutBall || sel.chargingHoldSec > 0) {
        this.clearManagerCharge(m, sel);
      }
      if (action2JustPressed && canAct) {
        this.executeShoot(sel, m.aimX, m.aimZ);
      }
    } else {
      // Explicit clean charge cancel (used by bots abandoning a skill charge without firing or entering recovery)
      if (input.cancelCharge && (m.holdStartedWithoutBall || sel.chargingHoldSec > 0)) {
        this.clearManagerCharge(m, sel);
      }

      if (action2JustPressed) {
        m.holdDuration = 0;
        m.holdStartedWithoutBall = true;
        m.chargeCancelled = false;
        m.chargeCancelReason = null;

        // Lock eligible rival at charge start; stays fixed for the entire charge!
        const target = this.findEligibleLockTarget(sel, m.aimX, m.aimZ);
        if (target) {
          const skill = getMatchupSkill(sel.faction, target.faction);
          m.lockedTargetId = target.id;
          m.lockedSkill = skill;
          sel.chargeLockedTargetId = target.id;
          sel.chargeLockedSkill = skill;
        } else {
          m.lockedTargetId = null;
          m.lockedSkill = null;
          sel.chargeLockedTargetId = null;
          sel.chargeLockedSkill = null;
        }
      }

      if (input.action2Down && m.holdStartedWithoutBall) {
        if (!m.chargeCancelled) {
          const prevHold = m.holdDuration;
          m.holdDuration = Math.min(TUNING.SIGNATURE_CHARGE_MAX, m.holdDuration + dt);
          sel.chargingHoldSec = m.holdDuration;

          // Validate locked target availability (never swaps to a 3rd faction!)
          if (m.lockedTargetId) {
            const lockedRival = this.athletesById.get(m.lockedTargetId);
            if (!this.isTargetAvailableForLock(sel, lockedRival, TUNING.LOCK_TARGET_BREAK_DIST)) {
              // Locked target became unavailable -> cancel signature with clear cue!
              m.chargeCancelled = true;
              m.chargeCancelReason = 'Target lost';
              m.lockedTargetId = null;
              m.lockedSkill = null;
              sel.chargingHoldSec = 0;
              sel.chargeReady = false;
              sel.chargeLockedTargetId = null;
              sel.chargeLockedSkill = null;
              sel.chargeCancelledTimer = 0.55;
              this.emitEvent({
                kind: 'sig_cancel',
                x: sel.x,
                z: sel.z,
                faction: sel.faction,
                label: m.isHuman ? 'TARGET LOST — SKILL CANCELLED' : undefined,
              });
            }
          } else if (m.holdDuration >= TUNING.SIGNATURE_HOLD_MIN && prevHold < TUNING.SIGNATURE_HOLD_MIN) {
            // Held long enough for a matchup skill, but no eligible rival was locked!
            m.chargeCancelled = true;
            m.chargeCancelReason = 'No target';
            sel.chargingHoldSec = 0;
            sel.chargeReady = false;
            sel.chargeLockedTargetId = null;
            sel.chargeLockedSkill = null;
            sel.chargeCancelledTimer = 0.55;
            this.emitEvent({
              kind: 'sig_cancel',
              x: sel.x,
              z: sel.z,
              faction: sel.faction,
              label: m.isHuman ? 'NO TARGET — SKILL CANCELLED' : undefined,
            });
          }

          if (!m.chargeCancelled && m.lockedTargetId && m.lockedSkill) {
            const wasReady = sel.chargeReady;
            sel.chargeReady = m.holdDuration >= TUNING.SIGNATURE_HOLD_MIN;
            sel.chargeLockedTargetId = m.lockedTargetId;
            sel.chargeLockedSkill = m.lockedSkill;

            if (!wasReady && sel.chargeReady && m.isHuman) {
              this.emitEvent({
                kind: 'sig_ready',
                x: sel.x,
                z: sel.z,
                faction: sel.faction,
                actionType: m.lockedSkill,
              });
            }

            // Paper -> Scissors Fold & Wrap: holding while moving away from locked Scissors triggers evasive backstep!
            if (
              sel.faction === 'paper' &&
              m.lockedSkill === 'fold_wrap' &&
              canAct &&
              sel.paperEvadeTimer <= 0 &&
              sel.paperEvadeCooldown <= 0 &&
              moveMag > 0.25
            ) {
              const lockedScissors = this.athletesById.get(m.lockedTargetId);
              if (lockedScissors) {
                const toThreatX = lockedScissors.x - sel.x;
                const toThreatZ = lockedScissors.z - sel.z;
                const dThreat = Math.hypot(toThreatX, toThreatZ) || 1;
                const moveDirX = input.moveX / moveMag;
                const moveDirZ = input.moveZ / moveMag;
                const dotTowardThreat =
                  (toThreatX / dThreat) * moveDirX + (toThreatZ / dThreat) * moveDirZ;

                if (dotTowardThreat < -0.25 && dThreat < 14) {
                  sel.paperEvadeTimer = TUNING.PAPER_EVADE_DURATION;
                  sel.paperEvadeCooldown = TUNING.PAPER_EVADE_COOLDOWN;
                  sel.paperEvadeDirX = moveDirX;
                  sel.paperEvadeDirZ = moveDirZ;
                  sel.paperBaitTimer = TUNING.PAPER_BAIT_MEMORY_SEC;
                  sel.facingX = toThreatX / dThreat;
                  sel.facingZ = toThreatZ / dThreat;
                }
              }
            }
          }
        }
      }

      if (action2JustReleased && m.holdStartedWithoutBall) {
        const heldTime = m.holdDuration;
        const wasCancelled = m.chargeCancelled;
        const lockedId = m.lockedTargetId;
        const lockedSkill = m.lockedSkill;

        this.clearManagerCharge(m, sel);

        if (canAct && !wasCancelled) {
          if (heldTime >= TUNING.SIGNATURE_HOLD_MIN) {
            // Re-verify locked target is still valid on release
            const targetObj = lockedId ? this.athletesById.get(lockedId) : undefined;
            if (
              lockedSkill &&
              this.isTargetAvailableForLock(sel, targetObj, TUNING.LOCK_TARGET_BREAK_DIST)
            ) {
              this.triggerAthleteAction(sel, lockedSkill, m.aimX, m.aimZ, lockedId);
            } else {
              sel.chargeCancelledTimer = 0.55;
              this.emitEvent({
                kind: 'sig_cancel',
                x: sel.x,
                z: sel.z,
                faction: sel.faction,
                label: m.isHuman ? 'TARGET LOST — SKILL CANCELLED' : undefined,
              });
            }
          } else {
            // Tap Clash -> Standard Clash!
            this.triggerAthleteAction(sel, 'standard_clash', m.aimX, m.aimZ, null);
          }
        }
      }
    }

    m.prevAction2Down = input.action2Down;
  }

  public triggerAthleteAction(
    athlete: AthleteState,
    type: ActionType,
    dirX: number,
    dirZ: number,
    targetId: string | null = null,
  ): void {
    const len = Math.hypot(dirX, dirZ) || 1;
    const nx = dirX / len;
    const nz = dirZ / len;

    athlete.actionType = type;
    athlete.actionPhase = 'windup';
    athlete.actionTimer = 0;
    athlete.actionDirX = nx;
    athlete.actionDirZ = nz;
    athlete.actionTargetId = targetId;
    athlete.facingX = nx;
    athlete.facingZ = nz;
    athlete.actionCommittedHit = false;
    athlete.actionId = this.actionSeq++;
    athlete.chargingHoldSec = 0;
    athlete.chargeReady = false;
    athlete.chargeLockedTargetId = null;
    athlete.chargeLockedSkill = null;

    if (type === 'poke') {
      this.emitEvent({ kind: 'poke', x: athlete.x, z: athlete.z, faction: athlete.faction });
    } else if (type !== 'none' && type !== 'standard_clash') {
      this.emitEvent({
        kind: 'sig_trigger',
        x: athlete.x,
        z: athlete.z,
        faction: athlete.faction,
        actionType: type,
      });
    }
  }

  public computePassPlan(
    carrier: AthleteState,
    aimX: number,
    aimZ: number,
  ): {
    targetMate: AthleteState | null;
    dirX: number;
    dirZ: number;
    spawnX: number;
    spawnZ: number;
  } {
    const len = Math.hypot(aimX, aimZ) || 1;
    let dirX = aimX / len;
    let dirZ = aimZ / len;

    let targetMate: AthleteState | null = null;
    let bestScore = -Infinity;

    for (const mate of this.athletes) {
      if (
        mate.faction !== carrier.faction ||
        mate.id === carrier.id ||
        mate.benchedTimer > 0 ||
        mate.knockdownTimer > 0
      ) {
        continue;
      }
      const dx = mate.x - carrier.x;
      const dz = mate.z - carrier.z;
      const dist = Math.hypot(dx, dz);
      if (dist < 2.2 || dist > TUNING.PASS_MAX_RANGE) continue;
      const dot = (dx / dist) * dirX + (dz / dist) * dirZ;
      if (dot < TUNING.PASS_ASSIST_CONE_DOT) continue;

      const gkPenalty = mate.role === 'gk' ? -0.25 : 0;
      const score = dot * 2.2 - dist * 0.025 + gkPenalty;
      if (score > bestScore) {
        bestScore = score;
        targetMate = mate;
      }
    }

    if (targetMate) {
      const dist = Math.hypot(targetMate.x - carrier.x, targetMate.z - carrier.z);
      const flightTime = Math.min(0.45, dist / TUNING.PASS_SPEED);
      const leadX = targetMate.x + targetMate.vx * flightTime * 0.45;
      const leadZ = targetMate.z + targetMate.vz * flightTime * 0.45;
      const dx = leadX - carrier.x;
      const dz = leadZ - carrier.z;
      const dLen = Math.hypot(dx, dz) || 1;
      dirX = dx / dLen;
      dirZ = dz / dLen;
    }

    const spawnX = carrier.x + dirX * (TUNING.BALL_DRIBBLE_OFFSET + 0.35);
    const spawnZ = carrier.z + dirZ * (TUNING.BALL_DRIBBLE_OFFSET + 0.35);
    return { targetMate, dirX, dirZ, spawnX, spawnZ };
  }

  public executePass(carrier: AthleteState, aimX: number, aimZ: number): void {
    if (this.ball.carrierId !== carrier.id) return;

    const { targetMate, dirX, dirZ, spawnX, spawnZ } = this.computePassPlan(carrier, aimX, aimZ);

    this.ball.carrierId = null;
    this.ball.lastTouchFaction = carrier.faction;
    this.ball.lastTouchAthleteId = carrier.id;
    this.ball.passTargetId = targetMate ? targetMate.id : null;
    this.ball.passLockTimer = targetMate ? TUNING.PASS_LOCK_DURATION : 0;
    // Track live ground pass origin for Scissors -> Paper Cut the Lane!
    this.ball.isGroundPass = true;
    this.ball.livePassOriginFaction = carrier.faction;
    this.ball.livePassOriginAthleteId = carrier.id;

    this.ball.x = spawnX;
    this.ball.z = spawnZ;
    this.ball.prevX = this.ball.x;
    this.ball.prevZ = this.ball.z;
    this.ball.y = TUNING.BALL_RADIUS;
    this.ball.vx = dirX * TUNING.PASS_SPEED;
    this.ball.vz = dirZ * TUNING.PASS_SPEED;
    this.ball.vy = 0.4;
    carrier.stealCooldown = TUNING.BALL_STEAL_COOLDOWN;
    carrier.facingX = dirX;
    carrier.facingZ = dirZ;

    if (this.restartFaction === carrier.faction && this.restartProtectionTimer > 0) {
      this.clearRestartProtection();
    }

    this.emitEvent({
      kind: 'pass',
      x: carrier.x,
      z: carrier.z,
      faction: carrier.faction,
    });
  }

  public computeAssistedShotDir(
    carrier: AthleteState,
    aimX: number,
    aimZ: number,
  ): { dirX: number; dirZ: number; spawnX: number; spawnZ: number } {
    const len = Math.hypot(aimX, aimZ) || 1;
    let dirX = aimX / len;
    let dirZ = aimZ / len;

    let bestGoalDot: number = TUNING.SHOT_ASSIST_CONE_DOT;
    let assistedDir: { x: number; z: number } | null = null;
    for (const f of FACTIONS) {
      if (f === carrier.faction) continue;
      const g = getGoalCenter(f);
      const dx = g.x - carrier.x;
      const dz = g.z - carrier.z;
      const dist = Math.hypot(dx, dz) || 1;
      const gx = dx / dist;
      const gz = dz / dist;
      const dot = gx * dirX + gz * dirZ;
      if (dot > bestGoalDot) {
        bestGoalDot = dot;
        assistedDir = { x: gx, z: gz };
      }
    }

    if (assistedDir) {
      const bx = dirX * 0.55 + assistedDir.x * 0.45;
      const bz = dirZ * 0.55 + assistedDir.z * 0.45;
      const bLen = Math.hypot(bx, bz) || 1;
      dirX = bx / bLen;
      dirZ = bz / bLen;
    }

    const spawnX = carrier.x + dirX * (TUNING.BALL_DRIBBLE_OFFSET + 0.45);
    const spawnZ = carrier.z + dirZ * (TUNING.BALL_DRIBBLE_OFFSET + 0.45);
    return { dirX, dirZ, spawnX, spawnZ };
  }

  public executeShoot(carrier: AthleteState, aimX: number, aimZ: number): void {
    if (this.ball.carrierId !== carrier.id) return;

    const { dirX, dirZ, spawnX, spawnZ } = this.computeAssistedShotDir(carrier, aimX, aimZ);

    this.ball.carrierId = null;
    this.ball.lastTouchFaction = carrier.faction;
    this.ball.lastTouchAthleteId = carrier.id;
    this.ball.passTargetId = null;
    this.ball.passLockTimer = 0;
    // Shots are NOT ground passes (cannot be claimed by Cut the Lane!)
    this.ball.isGroundPass = false;
    this.ball.livePassOriginFaction = null;
    this.ball.livePassOriginAthleteId = null;

    this.ball.x = spawnX;
    this.ball.z = spawnZ;
    this.ball.prevX = this.ball.x;
    this.ball.prevZ = this.ball.z;
    this.ball.y = TUNING.BALL_RADIUS + 0.15;
    this.ball.vx = dirX * TUNING.SHOT_SPEED;
    this.ball.vz = dirZ * TUNING.SHOT_SPEED;
    this.ball.vy = TUNING.SHOT_LIFT_VY;
    carrier.stealCooldown = TUNING.BALL_STEAL_COOLDOWN * 1.4;
    carrier.facingX = dirX;
    carrier.facingZ = dirZ;

    if (this.restartFaction === carrier.faction && this.restartProtectionTimer > 0) {
      this.clearRestartProtection();
    }

    this.emitEvent({
      kind: 'shot',
      x: carrier.x,
      z: carrier.z,
      faction: carrier.faction,
    });
  }

  private clearRestartProtection(): void {
    this.restartProtectionTimer = 0;
    this.restartFaction = null;
  }

  private getPhaseDurations(type: ActionType): {
    windup: number;
    active: number;
    recovery: number;
  } {
    switch (type) {
      case 'poke':
        return {
          windup: TUNING.POKE_WINDUP,
          active: TUNING.POKE_ACTIVE,
          recovery: TUNING.POKE_RECOVERY,
        };
      case 'standard_clash':
        return {
          windup: TUNING.STANDARD_WINDUP,
          active: TUNING.STANDARD_ACTIVE,
          recovery: TUNING.STANDARD_RECOVERY,
        };
      case 'shoulder_drive':
        return {
          windup: TUNING.SHOULDER_DRIVE_WINDUP,
          active: TUNING.SHOULDER_DRIVE_ACTIVE,
          recovery: TUNING.SHOULDER_DRIVE_RECOVERY,
        };
      case 'paper_wrap':
        return {
          windup: TUNING.PAPER_PRESSURE_WINDUP,
          active: TUNING.PAPER_PRESSURE_ACTIVE,
          recovery: TUNING.PAPER_PRESSURE_RECOVERY,
        };
      case 'cut_lane':
        return {
          windup: TUNING.CUT_LANE_WINDUP,
          active: TUNING.CUT_LANE_ACTIVE,
          recovery: TUNING.CUT_LANE_RECOVERY,
        };
      case 'brace':
        return {
          windup: TUNING.ROCK_WINDUP,
          active: TUNING.ROCK_ACTIVE,
          recovery: TUNING.ROCK_RECOVERY,
        };
      case 'fold_wrap':
        return {
          windup: TUNING.PAPER_WINDUP,
          active: TUNING.PAPER_ACTIVE,
          recovery: TUNING.PAPER_RECOVERY,
        };
      case 'cross_cut':
        return {
          windup: TUNING.SCISSORS_WINDUP,
          active: TUNING.SCISSORS_ACTIVE,
          recovery: TUNING.SCISSORS_RECOVERY,
        };
      default:
        return { windup: 0, active: 0, recovery: 0 };
    }
  }

  private advanceAthleteActionAndStatus(a: AthleteState, dt: number): boolean {
    if (a.stealCooldown > 0) a.stealCooldown = Math.max(0, a.stealCooldown - dt);
    if (a.chargeCancelledTimer > 0) a.chargeCancelledTimer = Math.max(0, a.chargeCancelledTimer - dt);
    if (a.paperEvadeCooldown > 0) a.paperEvadeCooldown = Math.max(0, a.paperEvadeCooldown - dt);
    if (a.paperBaitTimer > 0) a.paperBaitTimer = Math.max(0, a.paperBaitTimer - dt);
    if (a.baitedExpireTimer > 0) {
      a.baitedExpireTimer = Math.max(0, a.baitedExpireTimer - dt);
      if (a.baitedExpireTimer === 0) {
        a.baitedByPaperId = null;
        a.baitedActionId = 0;
      }
    }

    if (a.knockdownTimer > 0) {
      a.knockdownTimer = Math.max(0, a.knockdownTimer - dt);
      a.vx *= Math.exp(-6.0 * dt);
      a.vz *= Math.exp(-6.0 * dt);
      a.x += a.vx * dt;
      a.z += a.vz * dt;
      const c = clampInsideHexPitch(a.x, a.z, TUNING.ATHLETE_RADIUS);
      a.x = c.x;
      a.z = c.z;
      return true;
    }

    if (a.staggerTimer > 0) {
      a.staggerTimer = Math.max(0, a.staggerTimer - dt);
      a.vx *= Math.exp(-5.0 * dt);
      a.vz *= Math.exp(-5.0 * dt);
      a.x += a.vx * dt;
      a.z += a.vz * dt;
      const c = clampInsideHexPitch(a.x, a.z, TUNING.ATHLETE_RADIUS);
      a.x = c.x;
      a.z = c.z;
      return true;
    }

    if (a.paperEvadeTimer > 0) {
      a.paperEvadeTimer = Math.max(0, a.paperEvadeTimer - dt);
      a.vx = a.paperEvadeDirX * TUNING.PAPER_EVADE_SPEED;
      a.vz = a.paperEvadeDirZ * TUNING.PAPER_EVADE_SPEED;
      a.x += a.vx * dt;
      a.z += a.vz * dt;
      const c = clampInsideHexPitch(a.x, a.z, TUNING.ATHLETE_RADIUS);
      a.x = c.x;
      a.z = c.z;
      return true;
    }

    // Committed action state machine (remains attached to this athlete even after switching!)
    if (a.actionType !== 'none' && a.actionPhase !== 'none') {
      const dur = this.getPhaseDurations(a.actionType);
      a.actionTimer += dt;

      if (a.actionPhase === 'windup') {
        a.vx *= Math.exp(-10 * dt);
        a.vz *= Math.exp(-10 * dt);
        if (a.actionTimer >= dur.windup) {
          a.actionPhase = 'active';
          a.actionTimer = 0;
        }
      } else if (a.actionPhase === 'active') {
        if (a.actionType === 'poke') {
          a.vx = a.actionDirX * TUNING.POKE_LUNGE_SPEED;
          a.vz = a.actionDirZ * TUNING.POKE_LUNGE_SPEED;
        } else if (a.actionType === 'standard_clash') {
          a.vx = a.actionDirX * TUNING.STANDARD_LUNGE_SPEED;
          a.vz = a.actionDirZ * TUNING.STANDARD_LUNGE_SPEED;
        } else if (a.actionType === 'shoulder_drive') {
          a.vx = a.actionDirX * TUNING.SHOULDER_DRIVE_SPEED;
          a.vz = a.actionDirZ * TUNING.SHOULDER_DRIVE_SPEED;
        } else if (a.actionType === 'paper_wrap') {
          a.vx = a.actionDirX * TUNING.PAPER_PRESSURE_SPEED;
          a.vz = a.actionDirZ * TUNING.PAPER_PRESSURE_SPEED;
        } else if (a.actionType === 'cut_lane') {
          a.vx = a.actionDirX * TUNING.CUT_LANE_SPEED;
          a.vz = a.actionDirZ * TUNING.CUT_LANE_SPEED;
        } else if (a.actionType === 'brace') {
          a.vx *= Math.exp(-18 * dt);
          a.vz *= Math.exp(-18 * dt);
        } else if (a.actionType === 'fold_wrap') {
          a.vx = a.actionDirX * TUNING.PAPER_WRAP_LUNGE_SPEED;
          a.vz = a.actionDirZ * TUNING.PAPER_WRAP_LUNGE_SPEED;
        } else if (a.actionType === 'cross_cut') {
          a.vx = a.actionDirX * TUNING.SCISSORS_BURST_SPEED;
          a.vz = a.actionDirZ * TUNING.SCISSORS_BURST_SPEED;
        }

        if (a.actionTimer >= dur.active) {
          a.actionPhase = 'recovery';
          a.actionTimer = 0;
          if (!a.actionCommittedHit && a.actionType !== 'poke' && a.actionType !== 'brace') {
            this.emitEvent({
              kind: 'whiff',
              x: a.x,
              z: a.z,
              faction: a.faction,
              actionType: a.actionType,
            });
          }
        }
      } else if (a.actionPhase === 'recovery') {
        // Shoulder Drive retains slightly more forward carry momentum on a miss!
        const decay = a.actionType === 'shoulder_drive' ? 5.5 : 8.5;
        a.vx *= Math.exp(-decay * dt);
        a.vz *= Math.exp(-decay * dt);
        if (a.actionTimer >= dur.recovery) {
          a.actionType = 'none';
          a.actionPhase = 'none';
          a.actionTimer = 0;
          a.actionTargetId = null;
          a.actionCommittedHit = false;
        }
      }

      a.x += a.vx * dt;
      a.z += a.vz * dt;
      const c = clampInsideHexPitch(a.x, a.z, TUNING.ATHLETE_RADIUS);
      a.x = c.x;
      a.z = c.z;
      return true;
    }

    return false;
  }

  private updateControlledAthlete(
    a: AthleteState,
    input: ManagerInput,
    manager: ManagerState,
    dt: number,
  ): void {
    const busy = this.advanceAthleteActionAndStatus(a, dt);
    if (busy) return;

    const hasBall = this.ball.carrierId === a.id;
    let maxSpeed = TUNING.OUTFIELD_SPEED * (hasBall ? TUNING.CARRIER_SPEED_MULT : 1.0);
    if (a.chargingHoldSec > 0) {
      maxSpeed *= 0.86;
    }

    const moveMag = Math.min(1, Math.hypot(input.moveX, input.moveZ));
    let targetVx = 0;
    let targetVz = 0;
    if (moveMag > 0.1) {
      const len = Math.hypot(input.moveX, input.moveZ) || 1;
      targetVx = (input.moveX / len) * maxSpeed * moveMag;
      targetVz = (input.moveZ / len) * maxSpeed * moveMag;
    }

    const blend = 1 - Math.exp(-14 * dt);
    a.vx += (targetVx - a.vx) * blend;
    a.vz += (targetVz - a.vz) * blend;

    a.x += a.vx * dt;
    a.z += a.vz * dt;

    const clamped = clampInsideHexPitch(a.x, a.z, TUNING.ATHLETE_RADIUS);
    a.x = clamped.x;
    a.z = clamped.z;

    const turnBlend = 1 - Math.exp(-TUNING.TURN_RATE * dt);
    a.facingX += (manager.aimX - a.facingX) * turnBlend;
    a.facingZ += (manager.aimZ - a.facingZ) * turnBlend;
    const fLen = Math.hypot(a.facingX, a.facingZ) || 1;
    a.facingX /= fLen;
    a.facingZ /= fLen;

    const speed = Math.hypot(a.vx, a.vz);
    a.stridePhase += speed * dt * 1.1;
  }

  private updateGoalkeeperAI(gk: AthleteState, dt: number): void {
    const busy = this.advanceAthleteActionAndStatus(gk, dt);
    if (busy) return;

    const edge = getGoalEdge(gk.faction);
    const inX = -edge.outNormalX;
    const inZ = -edge.outNormalZ;

    if (this.ball.carrierId === gk.id) {
      const target = this.findOpenTeammate(gk);
      if (target) {
        const dx = target.x - gk.x;
        const dz = target.z - gk.z;
        const d = Math.hypot(dx, dz) || 1;
        this.executePass(gk, dx / d, dz / d);
      } else {
        this.executePass(gk, inX, inZ);
      }
      return;
    }

    const toBallX = this.ball.x - edge.midX;
    const toBallZ = this.ball.z - edge.midZ;
    const lateralProj = toBallX * edge.tangentX + toBallZ * edge.tangentZ;
    const clampedLat = Math.max(
      -TUNING.GOAL_HALF_WIDTH + 1.4,
      Math.min(TUNING.GOAL_HALF_WIDTH - 1.4, lateralProj * 0.65),
    );
    const distBallToGoal = Math.hypot(toBallX, toBallZ);

    const standOff = distBallToGoal < 14 ? 3.2 : 2.1;
    let targetX = edge.midX + inX * standOff + edge.tangentX * clampedLat;
    let targetZ = edge.midZ + inZ * standOff + edge.tangentZ * clampedLat;

    if (!this.ball.carrierId && distBallToGoal < TUNING.GOAL_CREASE_RADIUS * 0.9) {
      targetX = this.ball.x;
      targetZ = this.ball.z;
    }

    const ballSpeedTowardGoal = this.ball.vx * edge.outNormalX + this.ball.vz * edge.outNormalZ;
    const gkSpeed =
      ballSpeedTowardGoal > 10 && distBallToGoal < 24 ? TUNING.AI_GK_DIVE_SPEED : TUNING.GK_SPEED;

    const dx = targetX - gk.x;
    const dz = targetZ - gk.z;
    const dist = Math.hypot(dx, dz);
    if (dist > 0.2) {
      const sp = Math.min(gkSpeed, dist * 9);
      gk.vx = (dx / dist) * sp;
      gk.vz = (dz / dist) * sp;
    } else {
      gk.vx *= 0.8;
      gk.vz *= 0.8;
    }

    gk.x += gk.vx * dt;
    gk.z += gk.vz * dt;
    const c = clampInsideHexPitch(gk.x, gk.z, TUNING.GK_RADIUS);
    gk.x = c.x;
    gk.z = c.z;

    const bLen = Math.hypot(this.ball.x - gk.x, this.ball.z - gk.z) || 1;
    gk.facingX = (this.ball.x - gk.x) / bLen;
    gk.facingZ = (this.ball.z - gk.z) / bLen;
    gk.stridePhase += Math.hypot(gk.vx, gk.vz) * dt * 1.05;
  }

  private updateTeamTacticalAssignments(faction: FactionId, dt: number): void {
    const m = this.managers[faction];
    m.aiChaserCommitTimer = Math.max(0, m.aiChaserCommitTimer - dt);
    m.aiAttackGoalTimer = Math.max(0, m.aiAttackGoalTimer - dt);
    m.aiDecisionTimer = Math.max(0, m.aiDecisionTimer - dt);
    m.aiPokeCooldown = Math.max(0, m.aiPokeCooldown - dt);
    m.aiClashCooldown = Math.max(0, m.aiClashCooldown - dt);

    const carrier = this.ball.carrierId ? this.athletesById.get(this.ball.carrierId) ?? null : null;
    const myTeamHasBall = carrier?.faction === faction;

    if (myTeamHasBall && carrier && carrier.id === m.selectedAthleteId) {
      m.aiPossessionAge += dt;
    } else {
      m.aiPossessionAge = 0;
    }

    const outfielders = this.athletes.filter(
      (a) => a.faction === faction && a.role !== 'gk' && a.benchedTimer <= 0,
    );
    if (outfielders.length === 0) {
      m.aiChaserId = null;
      m.aiCoverId = null;
      m.aiSupportOutletId = null;
      m.aiFarRunnerId = null;
      return;
    }

    const isLoose = carrier === null;

    // 1. Primary ball contester (`aiChaserId`) with short commitment window so teammates don't thrash
    if (myTeamHasBall && carrier && carrier.role !== 'gk') {
      m.aiChaserId = carrier.id;
      m.aiChaserCommitTimer = TUNING.AI_CHASER_COMMIT_SEC;
    } else {
      const arrivalTimes = new Map<string, number>();
      let bestCandidate: AthleteState | null = null;
      let bestTime = Infinity;

      for (const a of outfielders) {
        let t: number;
        if (isLoose) {
          t = this.predictLooseBallIntercept(a).arrivalTime;
        } else if (carrier) {
          const d = Math.hypot(carrier.x - a.x, carrier.z - a.z);
          t = this.getAthleteAvailabilityPenaltySec(a) + d / TUNING.OUTFIELD_SPEED;
        } else {
          const d = Math.hypot(this.ball.x - a.x, this.ball.z - a.z);
          t = this.getAthleteAvailabilityPenaltySec(a) + d / TUNING.OUTFIELD_SPEED;
        }
        // Slight preference for mids/fwds over deep defenders when arrival times are close
        const roleBias = a.role === 'def' ? 0.14 : 0;
        const scoreTime = t + roleBias;
        arrivalTimes.set(a.id, scoreTime);
        if (scoreTime < bestTime) {
          bestTime = scoreTime;
          bestCandidate = a;
        }
      }

      const currentChaser = m.aiChaserId ? this.athletesById.get(m.aiChaserId) ?? null : null;
      const currentValid =
        currentChaser !== null &&
        currentChaser.faction === faction &&
        currentChaser.role !== 'gk' &&
        currentChaser.benchedTimer <= 0 &&
        currentChaser.knockdownTimer <= 0;

      if (currentValid && m.aiChaserCommitTimer > 0 && bestCandidate) {
        const curTime = arrivalTimes.get(currentChaser.id) ?? Infinity;
        if (bestTime + TUNING.AI_CHASER_HYSTERESIS_SEC < curTime) {
          m.aiChaserId = bestCandidate.id;
          m.aiChaserCommitTimer = TUNING.AI_CHASER_COMMIT_SEC;
        }
      } else if (bestCandidate) {
        m.aiChaserId = bestCandidate.id;
        m.aiChaserCommitTimer = TUNING.AI_CHASER_COMMIT_SEC;
      }
    }

    // 2. Support / Cover / Far-Runner assignments
    const nonChasers = outfielders.filter((a) => a.id !== m.aiChaserId);
    if (myTeamHasBall && carrier) {
      m.aiCoverId = null;

      // Nearest non-def supporting teammate becomes active support outlet (moves out of blocked lanes)
      let bestOutlet: AthleteState | null = null;
      let bestOutletDist = Infinity;
      for (const a of nonChasers) {
        const d = Math.hypot(a.x - carrier.x, a.z - carrier.z);
        const rolePen = a.role === 'def' ? 6 : 0;
        if (d + rolePen < bestOutletDist) {
          bestOutletDist = d + rolePen;
          bestOutlet = a;
        }
      }
      m.aiSupportOutletId = bestOutlet ? bestOutlet.id : null;

      // One forward/mid threatens the FAR rival goal without pulling the whole squad forward
      const primaryGoal = m.aiAttackGoal ?? this.pickBestAttackGoal(faction, carrier.x, carrier.z);
      const farGoal = FACTIONS.find((f) => f !== faction && f !== primaryGoal) ?? primaryGoal;
      const farGoalPos = getGoalCenter(farGoal);

      let bestFar: AthleteState | null = null;
      let bestFarScore = Infinity;
      for (const a of nonChasers) {
        if (a.id === m.aiSupportOutletId || a.role === 'def') continue;
        const dFar = Math.hypot(a.x - farGoalPos.x, a.z - farGoalPos.z);
        if (dFar < bestFarScore) {
          bestFarScore = dFar;
          bestFar = a;
        }
      }
      m.aiFarRunnerId = bestFar ? bestFar.id : null;
    } else {
      m.aiSupportOutletId = null;
      m.aiFarRunnerId = null;

      // Secondary athlete (`aiCoverId`): nearby passing lane on loose ball, or likely outlet cover on defense
      let bestCover: AthleteState | null = null;
      let bestCoverScore = Infinity;
      for (const a of nonChasers) {
        if (a.role === 'def') continue;
        const d = Math.hypot(a.x - this.ball.x, a.z - this.ball.z);
        const pen = this.getAthleteAvailabilityPenaltySec(a) * 10;
        if (d + pen < bestCoverScore) {
          bestCoverScore = d + pen;
          bestCover = a;
        }
      }
      m.aiCoverId = bestCover ? bestCover.id : null;
    }
  }

  private getGoalSideDefendTarget(a: AthleteState, playX: number, playZ: number): { x: number; z: number } {
    const edge = getGoalEdge(a.faction);
    const inX = -edge.outNormalX;
    const inZ = -edge.outNormalZ;
    const myGoal = getGoalCenter(a.faction);

    // Lateral spread by squadIndex (defenders are squadIndex 1, 2, 3)
    const slotLat = (a.squadIndex - 2) * 5.6;
    const toPlayX = playX - myGoal.x;
    const toPlayZ = playZ - myGoal.z;
    const distPlay = Math.hypot(toPlayX, toPlayZ) || 1;
    const depthFromGoal = Math.max(6.2, Math.min(13.5, distPlay * 0.42));

    const goalSideX = myGoal.x + (toPlayX / distPlay) * depthFromGoal + edge.tangentX * slotLat * 0.55;
    const goalSideZ = myGoal.z + (toPlayZ / distPlay) * depthFromGoal + edge.tangentZ * slotLat * 0.55;

    // Blend slightly with home anchor to preserve defensive shape across the goal mouth
    const baseAnchorX = myGoal.x + inX * 8.2 + edge.tangentX * slotLat;
    const baseAnchorZ = myGoal.z + inZ * 8.2 + edge.tangentZ * slotLat;
    return {
      x: goalSideX * 0.72 + baseAnchorX * 0.28,
      z: goalSideZ * 0.72 + baseAnchorZ * 0.28,
    };
  }

  private isSegmentBlockedByRival(
    faction: FactionId,
    ax: number,
    az: number,
    bx: number,
    bz: number,
    ballSpeed: number,
    interceptMargin: number,
  ): boolean {
    const abx = bx - ax;
    const abz = bz - az;
    const segLen = Math.hypot(abx, abz);
    if (segLen < 0.5) return false;
    const dirX = abx / segLen;
    const dirZ = abz / segLen;

    for (const rival of this.athletes) {
      if (rival.faction === faction || rival.benchedTimer > 0 || rival.knockdownTimer > 0) {
        continue;
      }
      const rx = rival.x - ax;
      const rz = rival.z - az;
      const along = rx * dirX + rz * dirZ;
      if (along < 0.6 || along > segLen + 1.2) continue;

      const clampedAlong = Math.max(0.6, Math.min(segLen, along));
      const cx = ax + dirX * clampedAlong;
      const cz = az + dirZ * clampedAlong;
      const perpDist = Math.hypot(rival.x - cx, rival.z - cz);

      const tBall = clampedAlong / (ballSpeed * 0.90);
      const reach = TUNING.BALL_PICKUP_RADIUS + 0.48;
      const tRival = Math.max(0, (perpDist - reach) / TUNING.OUTFIELD_SPEED);
      if (tRival <= tBall + interceptMargin) {
        return true;
      }
    }
    return false;
  }

  private computeOpenSupportOutletSpot(
    outlet: AthleteState,
    carrier: AthleteState,
    targetGoal: FactionId,
  ): { x: number; z: number } {
    const goalPos = getGoalCenter(targetGoal);
    const gx = goalPos.x - carrier.x;
    const gz = goalPos.z - carrier.z;
    const gLen = Math.hypot(gx, gz) || 1;
    const fx = gx / gLen;
    const fz = gz / gLen;
    const px = -fz;
    const pz = fx;

    const candidates: Array<{ x: number; z: number; bias: number }> = [
      { x: carrier.x + fx * 10.5 + px * 7.5, z: carrier.z + fz * 10.5 + pz * 7.5, bias: 1.0 },
      { x: carrier.x + fx * 10.5 - px * 7.5, z: carrier.z + fz * 10.5 - pz * 7.5, bias: 1.0 },
      { x: carrier.x + fx * 6.5 + px * 9.5, z: carrier.z + fz * 6.5 + pz * 9.5, bias: 0.78 },
      { x: carrier.x + fx * 6.5 - px * 9.5, z: carrier.z + fz * 6.5 - pz * 9.5, bias: 0.78 },
      { x: carrier.x - fx * 4.5 + px * 9.0, z: carrier.z - fz * 4.5 + pz * 9.0, bias: 0.45 },
      { x: carrier.x - fx * 4.5 - px * 9.0, z: carrier.z - fz * 4.5 - pz * 9.0, bias: 0.45 },
    ];

    let bestX = outlet.homeX;
    let bestZ = outlet.homeZ;
    let bestScore = -Infinity;

    for (const cand of candidates) {
      const c = clampInsideHexPitch(cand.x, cand.z, TUNING.ATHLETE_RADIUS + 3.0);
      const blocked = this.isSegmentBlockedByRival(
        carrier.faction,
        carrier.x,
        carrier.z,
        c.x,
        c.z,
        TUNING.PASS_SPEED,
        TUNING.AI_PASS_INTERCEPT_MARGIN,
      );
      let nearestRivalD = 18;
      for (const r of this.athletes) {
        if (r.faction === carrier.faction || r.benchedTimer > 0 || r.knockdownTimer > 0) continue;
        const d = Math.hypot(r.x - c.x, r.z - c.z);
        if (d < nearestRivalD) nearestRivalD = d;
      }
      const moveDist = Math.hypot(c.x - outlet.x, c.z - outlet.z);
      const score = (blocked ? -4.5 : 3.2) + cand.bias + Math.min(nearestRivalD, 11) * 0.28 - moveDist * 0.10;
      if (score > bestScore) {
        bestScore = score;
        bestX = c.x;
        bestZ = c.z;
      }
    }
    return { x: bestX, z: bestZ };
  }

  private findRivalLikelyOutlet(rivalCarrier: AthleteState): AthleteState | null {
    const rivalGoalTarget = this.pickBestAttackGoal(rivalCarrier.faction, rivalCarrier.x, rivalCarrier.z);
    const goalPos = getGoalCenter(rivalGoalTarget);
    let best: AthleteState | null = null;
    let bestScore = -Infinity;
    for (const mate of this.athletes) {
      if (
        mate.faction !== rivalCarrier.faction ||
        mate.id === rivalCarrier.id ||
        mate.role === 'gk' ||
        mate.benchedTimer > 0 ||
        mate.knockdownTimer > 0
      ) {
        continue;
      }
      const d = Math.hypot(mate.x - rivalCarrier.x, mate.z - rivalCarrier.z);
      if (d < 5 || d > 24) continue;
      const dGoal = Math.hypot(mate.x - goalPos.x, mate.z - goalPos.z);
      const score = -dGoal * 0.8 - d * 0.25;
      if (score > bestScore) {
        bestScore = score;
        best = mate;
      }
    }
    return best;
  }

  private updateTeammateAI(a: AthleteState, dt: number): void {
    const busy = this.advanceAthleteActionAndStatus(a, dt);
    if (busy) return;

    const m = this.managers[a.faction];
    const carrier = this.ball.carrierId ? this.athletesById.get(this.ball.carrierId) ?? null : null;
    const myTeamHasBall = carrier?.faction === a.faction;
    const isLoose = carrier === null;

    let targetX = a.homeX;
    let targetZ = a.homeZ;
    let sprintFull = false;

    if (this.ball.passTargetId === a.id && isLoose) {
      const intercept = this.predictLooseBallIntercept(a);
      targetX = intercept.x;
      targetZ = intercept.z;
      sprintFull = true;
    } else if (isLoose) {
      const intercept = this.predictLooseBallIntercept(a);
      if (a.id === m.aiChaserId) {
        // Primary contester goes straight for reachable loose-ball intercept point
        targetX = intercept.x;
        targetZ = intercept.z;
        sprintFull = true;
      } else if (a.id === m.aiCoverId) {
        // Second athlete moves into a nearby passing lane ready for immediate outlet once ball is won
        const openGoal = getGoalCenter(this.pickBestAttackGoal(a.faction, intercept.x, intercept.z));
        const gx = openGoal.x - intercept.x;
        const gz = openGoal.z - intercept.z;
        const gLen = Math.hypot(gx, gz) || 1;
        const side = a.squadIndex % 2 === 0 ? 1 : -1;
        targetX = intercept.x + (gx / gLen) * 6.5 + (-gz / gLen) * side * 7.2;
        targetZ = intercept.z + (gz / gLen) * 6.5 + (gx / gLen) * side * 7.2;
      } else if (a.role === 'def') {
        // Defenders always stay between play and their own goal
        const defPos = this.getGoalSideDefendTarget(a, intercept.x, intercept.z);
        targetX = defPos.x;
        targetZ = defPos.z;
      } else {
        targetX = a.homeX * 0.62 + intercept.x * 0.38;
        targetZ = a.homeZ * 0.62 + intercept.z * 0.38;
      }
    } else if (myTeamHasBall && carrier) {
      const primaryGoal = m.aiAttackGoal ?? this.pickBestAttackGoal(a.faction, carrier.x, carrier.z);
      const farGoal = FACTIONS.find((f) => f !== a.faction && f !== primaryGoal) ?? primaryGoal;

      if (a.id === m.aiSupportOutletId) {
        // Nearest supporting teammate actively moves out of blocked lanes to offer an open outlet
        const spot = this.computeOpenSupportOutletSpot(a, carrier, primaryGoal);
        targetX = spot.x;
        targetZ = spot.z;
      } else if (a.id === m.aiFarRunnerId) {
        // One runner threatens the far rival goal without pulling the whole squad forward
        const farPos = getGoalCenter(farGoal);
        const edge = getGoalEdge(farGoal);
        targetX = farPos.x - edge.outNormalX * 15.5 + edge.tangentX * ((a.squadIndex % 2 === 0 ? 1 : -1) * 4.5);
        targetZ = farPos.z - edge.outNormalZ * 15.5 + edge.tangentZ * ((a.squadIndex % 2 === 0 ? 1 : -1) * 4.5);
      } else if (a.role === 'def') {
        // Keep defenders between play and own goal so team isn't exposed to counterattack
        const defPos = this.getGoalSideDefendTarget(a, carrier.x, carrier.z);
        targetX = defPos.x;
        targetZ = defPos.z;
      } else if (a.role === 'fwd') {
        const goalPos = getGoalCenter(primaryGoal);
        const lateralSpread = (a.squadIndex - 9) * 7.5;
        const gx = goalPos.x - a.homeX;
        const gz = goalPos.z - a.homeZ;
        const gLen = Math.hypot(gx, gz) || 1;
        targetX = a.homeX * 0.38 + goalPos.x * 0.52 + (-gz / gLen) * lateralSpread;
        targetZ = a.homeZ * 0.38 + goalPos.z * 0.52 + (gx / gLen) * lateralSpread;
      } else {
        targetX = a.homeX * 0.58 + carrier.x * 0.32 + getGoalCenter(primaryGoal).x * 0.10;
        targetZ = a.homeZ * 0.58 + carrier.z * 0.32 + getGoalCenter(primaryGoal).z * 0.10;
      }

      const dCarrier = Math.hypot(targetX - carrier.x, targetZ - carrier.z);
      if (dCarrier < 8.0 && dCarrier > 0.1) {
        targetX += ((targetX - carrier.x) / dCarrier) * (8.0 - dCarrier);
        targetZ += ((targetZ - carrier.z) / dCarrier) * (8.0 - dCarrier);
      }
    } else if (carrier) {
      // Opponent has possession
      if (a.id === m.aiChaserId) {
        targetX = carrier.x + carrier.vx * 0.15;
        targetZ = carrier.z + carrier.vz * 0.15;
        sprintFull = true;
      } else if (a.id === m.aiCoverId) {
        // Cover the carrier's most likely passing outlet!
        const likelyOutlet = this.findRivalLikelyOutlet(carrier);
        if (likelyOutlet) {
          targetX = carrier.x * 0.42 + likelyOutlet.x * 0.58;
          targetZ = carrier.z * 0.42 + likelyOutlet.z * 0.58;
        } else {
          const defPos = this.getGoalSideDefendTarget(a, carrier.x, carrier.z);
          targetX = defPos.x * 0.5 + carrier.x * 0.5;
          targetZ = defPos.z * 0.5 + carrier.z * 0.5;
        }
      } else if (a.role === 'def') {
        const defPos = this.getGoalSideDefendTarget(a, carrier.x, carrier.z);
        targetX = defPos.x;
        targetZ = defPos.z;
      } else {
        const myGoal = getGoalCenter(a.faction);
        const threatWeight = Math.hypot(carrier.x - myGoal.x, carrier.z - myGoal.z) < 28 ? 0.42 : 0.25;
        targetX = a.homeX * (1 - threatWeight) + carrier.x * threatWeight;
        targetZ = a.homeZ * (1 - threatWeight) + carrier.z * threatWeight;
      }
    }

    const clampedTarget = clampInsideHexPitch(targetX, targetZ, TUNING.ATHLETE_RADIUS + 2.0);
    const dx = clampedTarget.x - a.x;
    const dz = clampedTarget.z - a.z;
    const dist = Math.hypot(dx, dz);
    const maxSpeed = sprintFull
      ? TUNING.OUTFIELD_SPEED
      : TUNING.OUTFIELD_SPEED * TUNING.AI_OUTFIELD_SPEED_MULT;

    let tvx = 0;
    let tvz = 0;
    if (dist > 0.35) {
      const sp = Math.min(maxSpeed, dist * 5.2);
      tvx = (dx / dist) * sp;
      tvz = (dz / dist) * sp;
    }

    const blend = 1 - Math.exp(-11 * dt);
    a.vx += (tvx - a.vx) * blend;
    a.vz += (tvz - a.vz) * blend;
    a.x += a.vx * dt;
    a.z += a.vz * dt;

    const c = clampInsideHexPitch(a.x, a.z, TUNING.ATHLETE_RADIUS);
    a.x = c.x;
    a.z = c.z;

    const sp = Math.hypot(a.vx, a.vz);
    if (sp > 0.8) {
      a.facingX = a.vx / sp;
      a.facingZ = a.vz / sp;
    } else {
      const bx = this.ball.x - a.x;
      const bz = this.ball.z - a.z;
      const bLen = Math.hypot(bx, bz) || 1;
      a.facingX = bx / bLen;
      a.facingZ = bz / bLen;
    }
    a.stridePhase += sp * dt * 1.05;
  }

  public evaluateShotCandidates(carrier: AthleteState): {
    best: {
      goalFaction: FactionId;
      rawAimX: number;
      rawAimZ: number;
      assistedDirX: number;
      assistedDirZ: number;
      score: number;
      distToGoal: number;
      blocked: boolean;
    } | null;
    byGoal: Partial<Record<FactionId, number>>;
  } {
    const byGoal: Partial<Record<FactionId, number>> = {};
    let best: {
      goalFaction: FactionId;
      rawAimX: number;
      rawAimZ: number;
      assistedDirX: number;
      assistedDirZ: number;
      score: number;
      distToGoal: number;
      blocked: boolean;
    } | null = null;

    // Test center and sides of goal mouth (including wider raw offsets to account for aim-assist center blend)
    const latOffsets = [
      0,
      -TUNING.GOAL_HALF_WIDTH * 0.45,
      TUNING.GOAL_HALF_WIDTH * 0.45,
      -TUNING.GOAL_HALF_WIDTH * 0.85,
      TUNING.GOAL_HALF_WIDTH * 0.85,
      -TUNING.GOAL_HALF_WIDTH * 1.25,
      TUNING.GOAL_HALF_WIDTH * 1.25,
    ];

    for (const goalFaction of FACTIONS) {
      if (goalFaction === carrier.faction) continue;
      const edge = getGoalEdge(goalFaction);
      const gk = this.athletesById.get(`${goalFaction}_0`) ?? null;
      let bestGoalScore = -1;

      for (const offset of latOffsets) {
        const targetX = edge.midX + edge.tangentX * offset;
        const targetZ = edge.midZ + edge.tangentZ * offset;
        const rdx = targetX - carrier.x;
        const rdz = targetZ - carrier.z;
        const rLen = Math.hypot(rdx, rdz) || 1;
        const rawAimX = rdx / rLen;
        const rawAimZ = rdz / rLen;

        // Evaluate the ACTUAL shot path executeShoot will produce (with aim assist!)
        const shot = this.computeAssistedShotDir(carrier, rawAimX, rawAimZ);
        const dirDotOut = shot.dirX * edge.outNormalX + shot.dirZ * edge.outNormalZ;
        if (dirDotOut < 0.20) continue;

        const curProj = shot.spawnX * edge.outNormalX + shot.spawnZ * edge.outNormalZ;
        const distToPlane = (TUNING.HEX_APOTHEM - curProj) / dirDotOut;
        if (distToPlane <= 0.5 || distToPlane > TUNING.AI_SHOT_MAX_RANGE) continue;

        const hitX = shot.spawnX + shot.dirX * distToPlane;
        const hitZ = shot.spawnZ + shot.dirZ * distToPlane;
        const impactLat = (hitX - edge.midX) * edge.tangentX + (hitZ - edge.midZ) * edge.tangentZ;
        if (Math.abs(impactLat) > TUNING.GOAL_HALF_WIDTH - TUNING.BALL_RADIUS * 0.85) {
          continue; // Assisted shot misses goal mouth
        }

        // Check defenders from BOTH rival factions along the actual shot path
        let blocked = false;
        let defenderPenalty = 0;
        for (const r of this.athletes) {
          if (r.faction === carrier.faction || r.benchedTimer > 0 || r.knockdownTimer > 0) continue;
          if (r.role === 'gk' && r.faction === goalFaction) continue; // evaluated separately below

          const rx = r.x - shot.spawnX;
          const rz = r.z - shot.spawnZ;
          const along = rx * shot.dirX + rz * shot.dirZ;
          if (along < 0.2 || along > distToPlane - 0.3) continue;

          const cx = shot.spawnX + shot.dirX * along;
          const cz = shot.spawnZ + shot.dirZ * along;
          const perp = Math.hypot(r.x - cx, r.z - cz);
          const tBall = along / TUNING.SHOT_SPEED;
          const hardBlockR = along < 14 ? 1.34 : 1.16;
          const interceptR = hardBlockR + TUNING.OUTFIELD_SPEED * tBall * 0.14;
          if (perp <= hardBlockR) {
            blocked = true;
            break;
          }
          if (perp <= interceptR) {
            defenderPenalty += 0.18 * (1 - (perp - hardBlockR) / Math.max(0.1, interceptR - hardBlockR));
          }
        }
        if (blocked) continue;

        // Evaluate goalkeeper coverage of this shot ray
        let gkScoreBonus = 0.22;
        if (gk && gk.benchedTimer <= 0 && gk.knockdownTimer <= 0) {
          const rx = gk.x - shot.spawnX;
          const rz = gk.z - shot.spawnZ;
          const along = Math.max(0.5, Math.min(distToPlane, rx * shot.dirX + rz * shot.dirZ));
          const cx = shot.spawnX + shot.dirX * along;
          const cz = shot.spawnZ + shot.dirZ * along;
          const gkPerp = Math.hypot(gk.x - cx, gk.z - cz);
          const tBallToGk = along / TUNING.SHOT_SPEED;
          const gkReach = TUNING.GK_RADIUS + TUNING.BALL_RADIUS + TUNING.AI_GK_DIVE_SPEED * tBallToGk * 0.45;
          if (gkPerp < TUNING.GK_RADIUS + TUNING.BALL_RADIUS + 0.35) {
            gkScoreBonus = -0.32; // Right into keeper's chest
          } else if (gkPerp < gkReach) {
            gkScoreBonus = -0.05 + 0.22 * (gkPerp / gkReach);
          } else {
            // Clean corner away from keeper!
            gkScoreBonus = 0.36;
          }
        }

        const distFactor = Math.max(0, 1 - distToPlane / TUNING.AI_SHOT_MAX_RANGE);
        const angleFactor = Math.min(1, dirDotOut);
        const score = 0.16 + distFactor * 0.56 + angleFactor * 0.22 + gkScoreBonus - defenderPenalty;

        if (score > bestGoalScore) {
          bestGoalScore = score;
        }
        if (!best || score > best.score) {
          best = {
            goalFaction,
            rawAimX,
            rawAimZ,
            assistedDirX: shot.dirX,
            assistedDirZ: shot.dirZ,
            score,
            distToGoal: distToPlane,
            blocked: false,
          };
        }
      }

      byGoal[goalFaction] = bestGoalScore;
    }

    return { best, byGoal };
  }

  public evaluatePassCandidates(carrier: AthleteState): {
    targetMate: AthleteState;
    aimX: number;
    aimZ: number;
    score: number;
    mateShotScore: number;
    progress: number;
  } | null {
    const carrierNearestRival = this.findNearestRival(carrier);
    const carrierPressure = carrierNearestRival
      ? Math.hypot(carrierNearestRival.x - carrier.x, carrierNearestRival.z - carrier.z)
      : 20;
    const carrierAttackGoal =
      this.managers[carrier.faction].aiAttackGoal ??
      this.pickBestAttackGoal(carrier.faction, carrier.x, carrier.z);
    const goalPos = getGoalCenter(carrierAttackGoal);
    const carrierDistGoal = Math.hypot(goalPos.x - carrier.x, goalPos.z - carrier.z);

    let best: {
      targetMate: AthleteState;
      aimX: number;
      aimZ: number;
      score: number;
      mateShotScore: number;
      progress: number;
    } | null = null;

    for (const mate of this.athletes) {
      if (
        mate.faction !== carrier.faction ||
        mate.id === carrier.id ||
        mate.benchedTimer > 0 ||
        mate.knockdownTimer > 0 ||
        mate.staggerTimer > 0
      ) {
        continue;
      }
      const dx = mate.x - carrier.x;
      const dz = mate.z - carrier.z;
      const dist = Math.hypot(dx, dz);
      if (dist < 4.5 || dist > 27.5) continue;

      const aimX = dx / dist;
      const aimZ = dz / dist;

      // Evaluate the EXACT pass executePass will actually make!
      const plan = this.computePassPlan(carrier, aimX, aimZ);
      if (!plan.targetMate || plan.targetMate.id !== mate.id) continue;

      const flightTime = Math.min(0.55, dist / TUNING.PASS_SPEED);
      const recvX = mate.x + mate.vx * flightTime * 0.45;
      const recvZ = mate.z + mate.vz * flightTime * 0.45;

      // Reject passes where any rival can arrive before the ball
      const blocked = this.isSegmentBlockedByRival(
        carrier.faction,
        plan.spawnX,
        plan.spawnZ,
        recvX,
        recvZ,
        TUNING.PASS_SPEED,
        TUNING.AI_PASS_INTERCEPT_MARGIN,
      );
      if (blocked) continue;

      // Only refuse a lane if a locked Scissors is sitting right on the pass line itself
      if (carrier.faction === 'paper') {
        let cutThreat = false;
        for (const r of this.athletes) {
          if (
            r.faction === 'scissors' &&
            r.benchedTimer <= 0 &&
            r.chargeLockedTargetId === carrier.id &&
            r.chargeLockedSkill === 'cut_lane'
          ) {
            const dSq = pointToSegmentDistSq(r.x, r.z, plan.spawnX, plan.spawnZ, recvX, recvZ);
            if (dSq < 2.4 * 2.4) {
              cutThreat = true;
              break;
            }
          }
        }
        if (cutThreat) continue;
      }

      const mateNearestRival = this.findNearestRival(mate);
      const mateOpenness = mateNearestRival
        ? Math.hypot(mateNearestRival.x - mate.x, mateNearestRival.z - mate.z)
        : 14;
      if (mateOpenness < 2.6) continue;

      const mateShot = this.evaluateShotCandidates(mate);
      const mateShotScore = mateShot.best ? mateShot.best.score : 0;

      const mateDistGoal = Math.hypot(goalPos.x - mate.x, goalPos.z - mate.z);
      const progress = (carrierDistGoal - mateDistGoal) / 16.0; // positive = forward, negative = back/side
      const underPressureBonus = carrierPressure < TUNING.AI_PRESSURE_RADIUS ? 0.34 : 0;
      const gkPenalty = mate.role === 'gk' ? -0.52 : 0;

      // Safe sideways/backward outlet stays positive when carrier is pressured or forward lane is clogged
      const progressTerm =
        progress >= 0
          ? Math.min(0.48, progress * 0.45)
          : carrierPressure < TUNING.AI_PRESSURE_RADIUS
            ? Math.max(-0.12, progress * 0.14)
            : Math.max(-0.36, progress * 0.34);

      const opennessTerm = Math.min(0.38, (mateOpenness - 2.5) * 0.05);
      const shotSetupTerm = mateShotScore > 0.32 ? mateShotScore * 0.62 : 0;
      const score = 0.08 + progressTerm + opennessTerm + shotSetupTerm + underPressureBonus + gkPenalty;

      if (!best || score > best.score) {
        best = { targetMate: mate, aimX, aimZ, score, mateShotScore, progress };
      }
    }

    return best;
  }

  private pickBestAttackGoal(myFaction: FactionId, fromX: number, fromZ: number): FactionId {
    let bestGoal: FactionId = FACTIONS.find((f) => f !== myFaction)!;
    let bestScore = -Infinity;

    for (const f of FACTIONS) {
      if (f === myFaction) continue;
      const g = getGoalCenter(f);
      const dist = Math.hypot(g.x - fromX, g.z - fromZ);
      let blockers = 0;
      for (const a of this.athletes) {
        if (a.faction === myFaction || a.benchedTimer > 0) continue;
        const dToGoal = Math.hypot(a.x - g.x, a.z - g.z);
        if (dToGoal < 14) blockers++;
      }
      const score = -dist * 0.9 - blockers * 4.5;
      if (score > bestScore) {
        bestScore = score;
        bestGoal = f;
      }
    }
    return bestGoal;
  }

  private findOpenTeammate(carrier: AthleteState): AthleteState | null {
    const pass = this.evaluatePassCandidates(carrier);
    return pass ? pass.targetMate : null;
  }

  private findNearestRival(a: AthleteState): AthleteState | null {
    let best: AthleteState | null = null;
    let bestD = Infinity;
    for (const other of this.athletes) {
      if (other.faction === a.faction || other.benchedTimer > 0 || other.knockdownTimer > 0) {
        continue;
      }
      const d = Math.hypot(other.x - a.x, other.z - a.z);
      if (d < bestD) {
        bestD = d;
        best = other;
      }
    }
    return best;
  }

  private computeCarryDirection(
    sel: AthleteState,
    targetGoalFaction: FactionId,
  ): { x: number; z: number } {
    const goal = getGoalCenter(targetGoalFaction);
    const gx = goal.x - sel.x;
    const gz = goal.z - sel.z;
    const gLen = Math.hypot(gx, gz) || 1;
    const baseAngle = Math.atan2(gz / gLen, gx / gLen);

    const offsets = [0, 0.42, -0.42, 0.85, -0.85, 1.35, -1.35];
    let bestX = gx / gLen;
    let bestZ = gz / gLen;
    let bestScore = -Infinity;

    for (const off of offsets) {
      const ang = baseAngle + off;
      const dx = Math.cos(ang);
      const dz = Math.sin(ang);
      const probeX = sel.x + dx * 5.2;
      const probeZ = sel.z + dz * 5.2;
      const clamped = clampInsideHexPitch(probeX, probeZ, TUNING.ATHLETE_RADIUS + 1.8);
      const wallPen = Math.hypot(clamped.x - probeX, clamped.z - probeZ) * 0.9;

      let rivalThreat = 0;
      for (const r of this.athletes) {
        if (r.faction === sel.faction || r.benchedTimer > 0 || r.knockdownTimer > 0) continue;
        const dProbe = Math.hypot(r.x - clamped.x, r.z - clamped.z);
        if (dProbe < 6.5) {
          rivalThreat += (6.5 - dProbe) * 0.55;
        }
        const dLine = Math.sqrt(pointToSegmentDistSq(r.x, r.z, sel.x, sel.z, clamped.x, clamped.z));
        if (dLine < 2.6) {
          rivalThreat += (2.6 - dLine) * 1.1;
        }
      }

      const progressBonus = Math.cos(off) * 1.8;
      const score = progressBonus - rivalThreat - wallPen;
      if (score > bestScore) {
        bestScore = score;
        bestX = dx;
        bestZ = dz;
      }
    }
    return { x: bestX, z: bestZ };
  }

  private getSkillWindup(skill: MatchupSkillType): number {
    return this.getPhaseDurations(skill).windup;
  }

  /**
   * Evaluates whether a bot should START charging a specific matchup skill against `rival`,
   * scoring the opening against charge time + wind-up + visible animation/movement cues.
   */
  private shouldStartMatchupSkill(sel: AthleteState, rival: AthleteState): MatchupSkillType | null {
    const skill = getMatchupSkill(sel.faction, rival.faction);
    if (!skill) return null;
    if (!this.isTargetAvailableForLock(sel, rival, TUNING.LOCK_TARGET_MAX_DIST - 1.5)) return null;

    const dx = rival.x - sel.x;
    const dz = rival.z - sel.z;
    const dist = Math.hypot(dx, dz) || 1;
    const toRivalX = dx / dist;
    const toRivalZ = dz / dist;
    const toSelX = -toRivalX;
    const toSelZ = -toRivalZ;

    const rivalSpeed = Math.hypot(rival.vx, rival.vz);
    const rivalVelDotToMe =
      rivalSpeed > 0.5 ? (rival.vx / rivalSpeed) * toSelX + (rival.vz / rivalSpeed) * toSelZ : 0;
    const rivalFaceX = rival.actionType !== 'none' ? rival.actionDirX : rival.facingX;
    const rivalFaceZ = rival.actionType !== 'none' ? rival.actionDirZ : rival.facingZ;
    const myFrontDotOnRival = toSelX * rivalFaceX + toSelZ * rivalFaceZ;

    const timeToActive = TUNING.SIGNATURE_HOLD_MIN + this.getSkillWindup(skill);
    const rivalWin = this.getRemainingActionWindow(rival);

    switch (skill) {
      case 'shoulder_drive': {
        // Rock -> Scissors: Scissors committing straight into Rock's path
        if (dist < 3.0 || dist > 11.5) return null;
        const scissorsStraightCommit =
          (rivalSpeed >= 3.4 && rivalVelDotToMe >= 0.45) ||
          ((rival.actionType === 'standard_clash' || rival.actionType === 'poke') &&
            rivalWin.remainingCommitted >= timeToActive * 0.5 &&
            rivalFaceX * toSelX + rivalFaceZ * toSelZ >= 0.45);
        return scissorsStraightCommit ? skill : null;
      }

      case 'brace': {
        // Rock -> Paper: incoming frontal Paper clash (or Paper charging/closing straight head-on)
        if (dist < 2.2 || dist > 9.0) return null;
        const paperApproachingFrontally =
          (rival.chargingHoldSec > 0 && rival.chargeLockedTargetId === sel.id) ||
          (rivalSpeed >= 4.0 && rivalVelDotToMe >= 0.55 && this.ball.carrierId !== rival.id) ||
          ((rival.actionType === 'standard_clash' || rival.actionType === 'paper_wrap') &&
            rivalWin.remainingCommitted >= timeToActive * 0.40 &&
            rivalFaceX * toSelX + rivalFaceZ * toSelZ >= 0.50);
        return paperApproachingFrontally ? skill : null;
      }

      case 'paper_wrap': {
        // Paper -> Rock: Rock exposes a planted or recovering flank
        if (dist < 2.4 || dist > 9.0) return null;
        const rockPlantedOrRecovering =
          rivalSpeed <= TUNING.PAPER_PRESSURE_ROCK_PLANTED_SPEED + 0.6 ||
          rival.actionType === 'brace' ||
          rivalWin.totalRemaining >= timeToActive;
        const flankReachable = myFrontDotOnRival < 0.72;
        const nearPlay =
          this.ball.carrierId === rival.id ||
          Math.hypot(rival.x - this.ball.x, rival.z - this.ball.z) < 5.5;
        return rockPlantedOrRecovering && flankReachable && nearPlay ? skill : null;
      }

      case 'fold_wrap': {
        // Paper -> Scissors: Scissors closing in to clash so Paper can backstep-bait a specific miss
        if (dist < 2.2 || dist > 8.0) return null;
        const scissorsAggressive =
          ((rival.actionType === 'standard_clash' || rival.actionType === 'cross_cut') &&
            (rival.actionPhase === 'windup' || rival.actionPhase === 'active')) ||
          (rivalSpeed >= 4.0 && rivalVelDotToMe >= 0.48 && this.ball.carrierId !== rival.id);
        return scissorsAggressive ? skill : null;
      }

      case 'cut_lane': {
        // Scissors -> Paper: Paper carries ball with a reachable teammate (or live ground pass already moving)
        if (
          this.ball.carrierId === null &&
          this.ball.isGroundPass &&
          this.ball.livePassOriginAthleteId === rival.id
        ) {
          // Live pass already flying: check if we can reach path after charge + windup
          const projX = this.ball.x + this.ball.vx * timeToActive;
          const projZ = this.ball.z + this.ball.vz * timeToActive;
          const dIntercept = Math.hypot(projX - sel.x, projZ - sel.z);
          if (dIntercept <= TUNING.CUT_LANE_SPEED * TUNING.CUT_LANE_ACTIVE + TUNING.CUT_LANE_INTERCEPT_RADIUS) {
            return skill;
          }
          return null;
        }
        if (this.ball.carrierId !== rival.id) return null;
        if (dist < 3.6 || dist > 14.5) return null;
        const outlet = this.findRivalLikelyOutlet(rival);
        if (!outlet) return null;
        const laneDist = Math.sqrt(pointToSegmentDistSq(sel.x, sel.z, rival.x, rival.z, outlet.x, outlet.z));
        return laneDist <= 8.5 ? skill : null;
      }

      case 'cross_cut': {
        // Scissors -> Rock: committed Rock exposes a flank with enough remaining window for charge + windup
        if (dist < 2.4 || dist > 9.5) return null;
        const rockCommitted =
          rival.actionType !== 'none' &&
          rivalWin.totalRemaining >= timeToActive * 0.85;
        const flankReachable = myFrontDotOnRival < 0.72;
        return rockCommitted && flankReachable ? skill : null;
      }
    }
  }

  /**
   * Evaluates an active AI skill charge: decides whether to keep holding, release on target,
   * or cleanly cancel (`cancelCharge = true`, zero dash/recovery!).
   */
  private evaluateActiveSkillCharge(
    sel: AthleteState,
    m: ManagerState,
    locked: AthleteState,
    skill: MatchupSkillType,
  ): { decision: 'hold' | 'release' | 'cancel'; moveX: number; moveZ: number } {
    const ldx = locked.x - sel.x;
    const ldz = locked.z - sel.z;
    const lDist = Math.hypot(ldx, ldz) || 1;
    const lx = ldx / lDist;
    const lz = ldz / lDist;
    const ready = m.holdDuration >= TUNING.SIGNATURE_HOLD_MIN;

    const lockedSpeed = Math.hypot(locked.vx, locked.vz);
    const lockedVelDotToMe =
      lockedSpeed > 0.5 ? (locked.vx / lockedSpeed) * -lx + (locked.vz / lockedSpeed) * -lz : 0;
    const lockedFaceX = locked.actionType !== 'none' ? locked.actionDirX : locked.facingX;
    const lockedFaceZ = locked.actionType !== 'none' ? locked.actionDirZ : locked.facingZ;
    const myFrontDotOnLocked = -lx * lockedFaceX + -lz * lockedFaceZ;
    const lockedWin = this.getRemainingActionWindow(locked);

    switch (skill) {
      case 'shoulder_drive': {
        const committing =
          (lockedSpeed >= 3.2 && lockedVelDotToMe >= 0.45) ||
          ((locked.actionType === 'standard_clash' || locked.actionType === 'poke') &&
            (locked.actionPhase === 'windup' || locked.actionPhase === 'active'));
        if (ready && committing && lDist <= TUNING.SHOULDER_DRIVE_REACH + 2.0) {
          return { decision: 'release', moveX: lx, moveZ: lz };
        }
        if (
          m.holdDuration > TUNING.AI_PRESSURE_HOLD_MAX ||
          lDist > 11.5 ||
          (m.holdDuration > 0.28 && !committing)
        ) {
          return { decision: 'cancel', moveX: lx, moveZ: lz };
        }
        return { decision: 'hold', moveX: lx, moveZ: lz };
      }

      case 'brace': {
        const paperIncomingClash =
          (locked.actionType === 'standard_clash' || locked.actionType === 'paper_wrap') &&
          (locked.actionPhase === 'windup' || locked.actionPhase === 'active') &&
          lDist <= TUNING.ROCK_BRACE_RADIUS + 2.6;
        const paperInFront =
          lx * sel.facingX + lz * sel.facingZ >= TUNING.ROCK_BRACE_FRONT_DOT * 0.9 || true;
        if (ready && paperIncomingClash && paperInFront) {
          return { decision: 'release', moveX: lx, moveZ: lz };
        }
        if (
          m.holdDuration > TUNING.AI_BRACE_HOLD_MAX ||
          lDist > 11.0 ||
          (m.holdDuration > 0.36 && lockedVelDotToMe < 0.1 && locked.actionType === 'none')
        ) {
          return { decision: 'cancel', moveX: lx, moveZ: lz };
        }
        return { decision: 'hold', moveX: lx, moveZ: lz };
      }

      case 'paper_wrap': {
        // Steer around Rock's flank while holding!
        const sideSign = lx * lockedFaceZ - lz * lockedFaceX >= 0 ? 1 : -1;
        const flankMoveX = lx * 0.38 + -lz * sideSign * 0.92;
        const flankMoveZ = lz * 0.38 + lx * sideSign * 0.92;
        const rockVulnerable =
          lockedSpeed <= TUNING.PAPER_PRESSURE_ROCK_PLANTED_SPEED ||
          locked.actionType === 'brace' ||
          locked.actionPhase === 'recovery' ||
          locked.actionPhase === 'active';
        if (
          ready &&
          myFrontDotOnLocked < TUNING.PAPER_PRESSURE_FLANK_MAX_FRONT_DOT - 0.04 &&
          rockVulnerable &&
          lDist <= TUNING.PAPER_PRESSURE_REACH + 1.9
        ) {
          return { decision: 'release', moveX: lx, moveZ: lz };
        }
        if (
          m.holdDuration > TUNING.AI_PRESSURE_HOLD_MAX ||
          lDist > 10.5 ||
          (m.holdDuration > 0.42 && !rockVulnerable && myFrontDotOnLocked > 0.62)
        ) {
          return { decision: 'cancel', moveX: flankMoveX, moveZ: flankMoveZ };
        }
        return { decision: 'hold', moveX: flankMoveX, moveZ: flankMoveZ };
      }

      case 'fold_wrap': {
        // Backstep away from Scissors to bait a specific missed attack, then wrap during THAT recovery!
        const baitedReady =
          locked.baitedByPaperId === sel.id &&
          locked.baitedActionId > 0 &&
          locked.baitedActionId === locked.actionId &&
          locked.actionPhase === 'recovery' &&
          lockedWin.remainingRecovery >= TUNING.PAPER_WINDUP &&
          lDist <= TUNING.PAPER_WRAP_REACH + 2.3;
        if (ready && baitedReady) {
          return { decision: 'release', moveX: lx, moveZ: lz };
        }
        if (m.holdDuration > TUNING.AI_FOLD_HOLD_MAX || lDist > 10.5) {
          return { decision: 'cancel', moveX: -lx, moveZ: -lz };
        }
        return { decision: 'hold', moveX: -lx, moveZ: -lz };
      }

      case 'cut_lane': {
        // ONLY release when locked Paper fires a live ground pass whose path Scissors can cross!
        if (
          ready &&
          this.ball.carrierId === null &&
          this.ball.isGroundPass &&
          this.ball.livePassOriginFaction === 'paper' &&
          this.ball.livePassOriginAthleteId === locked.id
        ) {
          const activeHorizon = TUNING.CUT_LANE_WINDUP + TUNING.CUT_LANE_ACTIVE * 0.72;
          const ballFutureX = this.ball.x + this.ball.vx * activeHorizon;
          const ballFutureZ = this.ball.z + this.ball.vz * activeHorizon;
          const bdx = ballFutureX - sel.x;
          const bdz = ballFutureZ - sel.z;
          const bDist = Math.hypot(bdx, bdz) || 1;
          const maxReach =
            TUNING.CUT_LANE_SPEED * TUNING.CUT_LANE_ACTIVE + TUNING.CUT_LANE_INTERCEPT_RADIUS;
          if (bDist <= maxReach) {
            return { decision: 'release', moveX: bdx / bDist, moveZ: bdz / bDist };
          }
          // Pass went out of reach -> cancel cleanly without dashing into recovery!
          return { decision: 'cancel', moveX: lx, moveZ: lz };
        }

        // Cancel cleanly if Paper lost the ball (without passing), shot, or timed out!
        const paperStillHolding = this.ball.carrierId === locked.id;
        const livePassFromLocked =
          this.ball.carrierId === null &&
          this.ball.isGroundPass &&
          this.ball.livePassOriginAthleteId === locked.id;
        if (m.holdDuration > TUNING.AI_CUT_LANE_HOLD_MAX || (!paperStillHolding && !livePassFromLocked)) {
          return { decision: 'cancel', moveX: lx, moveZ: lz };
        }

        // Shadow the likeliest passing lane while waiting
        const outlet = this.findRivalLikelyOutlet(locked);
        if (outlet) {
          const midX = locked.x * 0.45 + outlet.x * 0.55;
          const midZ = locked.z * 0.45 + outlet.z * 0.55;
          const mdx = midX - sel.x;
          const mdz = midZ - sel.z;
          const md = Math.hypot(mdx, mdz) || 1;
          return { decision: 'hold', moveX: mdx / md, moveZ: mdz / md };
        }
        return { decision: 'hold', moveX: lx, moveZ: lz };
      }

      case 'cross_cut': {
        // Burst diagonally onto committed/recovering Rock's flank if remaining window >= windup!
        const sideSign = lx * lockedFaceZ - lz * lockedFaceX >= 0 ? 1 : -1;
        const flankMoveX = lx * 0.45 + -lz * sideSign * 0.89;
        const flankMoveZ = lz * 0.45 + lx * sideSign * 0.89;

        const rockVulnerable =
          locked.actionType !== 'none' && lockedWin.totalRemaining >= TUNING.SCISSORS_WINDUP;
        if (
          ready &&
          rockVulnerable &&
          myFrontDotOnLocked < TUNING.SCISSORS_FLANK_MAX_FRONT_DOT - 0.04 &&
          lDist <= TUNING.SCISSORS_REACH + 2.6
        ) {
          return { decision: 'release', moveX: lx, moveZ: lz };
        }
        if (
          m.holdDuration > TUNING.AI_PRESSURE_HOLD_MAX ||
          lDist > 11.0 ||
          (m.holdDuration > 0.32 && locked.actionType === 'none')
        ) {
          return { decision: 'cancel', moveX: flankMoveX, moveZ: flankMoveZ };
        }
        return { decision: 'hold', moveX: flankMoveX, moveZ: flankMoveZ };
      }
    }
  }

  /**
   * AI Managers use the exact same ManagerInput, movement, pickup, pass, shot,
   * and matchup skill rules as human players.
   */
  private computeAIManagerInput(faction: FactionId, dt: number): ManagerInput {
    const m = this.managers[faction];
    const inp = createEmptyInput();

    m.aiSignatureCooldown = Math.max(0, m.aiSignatureCooldown - dt);
    m.aiPassTimer = Math.max(0, m.aiPassTimer - dt);
    m.aiReactionTimer = Math.max(0, m.aiReactionTimer - dt);

    const sel = this.athletesById.get(m.selectedAthleteId);
    if (!sel || sel.benchedTimer > 0) return inp;

    const hasBall = this.ball.carrierId === sel.id;

    // === 1. ON-BALL DECISION ENGINE (Shoot vs Pass vs Carry on tunable interval) ===
    if (hasBall) {
      m.aiIntent = 'none';
      m.aiTargetId = null;

      // Evaluate shots on BOTH rival goals using the exact assisted shot path
      const shotEval = this.evaluateShotCandidates(sel);

      // Maintain committed target rival goal briefly to avoid jitter, switch early when other goal clearly opens
      const otherFactions = FACTIONS.filter((f) => f !== faction);
      const score0 = shotEval.byGoal[otherFactions[0]] ?? -1;
      const score1 = shotEval.byGoal[otherFactions[1]] ?? -1;
      if (!m.aiAttackGoal || m.aiAttackGoal === faction || m.aiAttackGoalTimer <= 0) {
        if (score0 > -0.5 || score1 > -0.5) {
          m.aiAttackGoal = score0 >= score1 ? otherFactions[0] : otherFactions[1];
        } else {
          m.aiAttackGoal = this.pickBestAttackGoal(faction, sel.x, sel.z);
        }
        m.aiAttackGoalTimer = TUNING.AI_GOAL_COMMIT_SEC;
      } else {
        const curGoal = m.aiAttackGoal;
        const altGoal = otherFactions[0] === curGoal ? otherFactions[1] : otherFactions[0];
        const curScore = shotEval.byGoal[curGoal] ?? -1;
        const altScore = shotEval.byGoal[altGoal] ?? -1;
        if (altScore > curScore + TUNING.AI_GOAL_SWITCH_MARGIN && altScore >= TUNING.AI_SHOT_SCORE_THRESHOLD) {
          m.aiAttackGoal = altGoal;
          m.aiAttackGoalTimer = TUNING.AI_GOAL_COMMIT_SEC;
        }
      }

      const carryDir = this.computeCarryDirection(sel, m.aiAttackGoal);
      inp.moveX = carryDir.x;
      inp.moveZ = carryDir.z;

      // If K was still held from prior off-ball tick, release 1 tick so executeShoot gets clean rising edge
      if (m.prevAction2Down) {
        inp.action2Down = false;
        return inp;
      }

      if (m.aiDecisionTimer <= 0) {
        m.aiDecisionTimer = TUNING.AI_ON_BALL_DECISION_SEC;

        const bestShot = shotEval.best;
        const bestPass = this.evaluatePassCandidates(sel);
        const nearestRival = this.findNearestRival(sel);
        const rivalDist = nearestRival ? Math.hypot(nearestRival.x - sel.x, nearestRival.z - sel.z) : 20;

        // Option A: Shoot through a clear lane (arcade-paced: brief touch then fire!)
        const bestShotScore = bestShot && !bestShot.blocked ? bestShot.score : 0;
        const canShootNow =
          bestShot !== null &&
          !bestShot.blocked &&
          bestShot.score >= TUNING.AI_SHOT_SCORE_THRESHOLD &&
          (m.aiPossessionAge >= TUNING.AI_MIN_TOUCH_BEFORE_SHOT_SEC || bestShot.score >= 0.58);

        if (canShootNow && bestShot) {
          // Only prefer a pass over a valid shot if a teammate has an overwhelmingly better open shot
          const passClearlyBetter =
            bestPass !== null && bestPass.mateShotScore > bestShot.score + 0.28 && rivalDist < 4.2;
          if (!passClearlyBetter) {
            inp.moveX = bestShot.rawAimX;
            inp.moveZ = bestShot.rawAimZ;
            inp.action2Down = true;
            m.aiAttackGoal = bestShot.goalFaction;
            return inp;
          }
        }

        // Option B: Pass to reachable teammate through an unblocked lane (avoid midfield hot-potato!)
        if (bestPass !== null && bestPass.score >= TUNING.AI_PASS_SCORE_THRESHOLD) {
          const rivalInFront =
            nearestRival !== null &&
            ((nearestRival.x - sel.x) * carryDir.x + (nearestRival.z - sel.z) * carryDir.z) /
              Math.max(0.1, rivalDist) >
              0.25;
          const underImmediateThreat =
            rivalDist < 3.0 || (rivalInFront && rivalDist < TUNING.AI_PRESSURE_RADIUS);
          const setsUpBetterShot =
            bestPass.mateShotScore >= TUNING.AI_SHOT_SCORE_THRESHOLD &&
            bestPass.mateShotScore > bestShotScore + 0.16;
          const progressiveRelease =
            m.aiPossessionAge >= TUNING.AI_MIN_TOUCH_BEFORE_PASS_SEC &&
            bestPass.progress >= 0.42 &&
            rivalInFront &&
            rivalDist < 7.2;

          if (underImmediateThreat || setsUpBetterShot || progressiveRelease) {
            inp.moveX = bestPass.aimX;
            inp.moveZ = bestPass.aimZ;
            inp.action1Pressed = true;
            m.aiPassTimer = TUNING.AI_ON_BALL_DECISION_SEC * 2;
            return inp;
          }
        }
      }

      // Option C: Carry into open space / shooting lane
      return inp;
    }

    // === 2. EXPLICIT OFF-BALL INTENTS: TAP CLASH & ACTIVE SKILL CHARGE ===

    // 2a. Explicit standard clash tap MUST release on the very next tick!
    if (m.aiIntent === 'tap_clash') {
      const tObj = m.aiTargetId ? this.athletesById.get(m.aiTargetId) : null;
      if (tObj) {
        const tdx = tObj.x - sel.x;
        const tdz = tObj.z - sel.z;
        const td = Math.hypot(tdx, tdz) || 1;
        inp.moveX = tdx / td;
        inp.moveZ = tdz / td;
      }
      inp.action2Down = false;
      m.aiIntent = 'none';
      m.aiTargetId = null;
      m.aiClashCooldown = TUNING.AI_CLASH_COOLDOWN;
      return inp;
    }

    // 2b. Explicit active skill charge: steer, release when ripe, OR cancel cleanly (zero dash/recovery!)
    if (m.aiIntent === 'charge_skill') {
      if (!m.holdStartedWithoutBall || m.chargeCancelled) {
        m.aiIntent = 'none';
        m.aiTargetId = null;
        inp.action2Down = false;
        inp.cancelCharge = true;
        return inp;
      }

      const locked = m.lockedTargetId ? this.athletesById.get(m.lockedTargetId) : null;
      const skill = m.lockedSkill;
      if (!locked || !skill) {
        m.aiIntent = 'none';
        m.aiTargetId = null;
        inp.action2Down = false;
        inp.cancelCharge = true;
        return inp;
      }

      const evalCharge = this.evaluateActiveSkillCharge(sel, m, locked, skill);
      inp.moveX = evalCharge.moveX;
      inp.moveZ = evalCharge.moveZ;

      if (evalCharge.decision === 'release') {
        m.aiIntent = 'none';
        m.aiTargetId = null;
        inp.action2Down = false;
        m.aiSignatureCooldown = TUNING.AI_SIGNATURE_COOLDOWN + this.rand() * 0.7;
        return inp;
      }
      if (evalCharge.decision === 'cancel') {
        m.aiIntent = 'none';
        m.aiTargetId = null;
        inp.action2Down = false;
        inp.cancelCharge = true;
        m.aiSignatureCooldown = Math.max(m.aiSignatureCooldown, 0.55);
        return inp;
      }
      inp.action2Down = true;
      return inp;
    }

    // Safety guard: if somehow holding without an intent, cancel cleanly
    if (m.holdStartedWithoutBall || m.prevAction2Down) {
      inp.action2Down = false;
      inp.cancelCharge = true;
      return inp;
    }

    // === 3. AUTO-SWITCH TO ASSIGNED PRIMARY BALL CONTESTER ===
    if (m.aiReactionTimer <= 0 && m.aiChaserId && m.aiChaserId !== sel.id && sel.actionPhase === 'none') {
      const nextBySwitch = this.findBestOutfielderForBall(faction, sel.id);
      if (nextBySwitch && nextBySwitch.id === m.aiChaserId) {
        inp.switchPressed = true;
        m.aiReactionTimer = TUNING.AI_REACTION_DELAY_MIN;
        return inp;
      }
    }

    const carrier = this.ball.carrierId ? this.athletesById.get(this.ball.carrierId) ?? null : null;

    // === 4. LOOSE BALL DECISION STATE (Chase reachable pickup point, NOT nearest rival!) ===
    if (carrier === null) {
      const intercept = this.predictLooseBallIntercept(sel);
      const idx = intercept.x - sel.x;
      const idz = intercept.z - sel.z;
      const iDist = Math.hypot(idx, idz) || 1;
      inp.moveX = idx / iDist;
      inp.moveZ = idz / iDist;

      // Only contest a rival if they are simultaneously arriving right on top of the ball!
      const ballDist = Math.hypot(this.ball.x - sel.x, this.ball.z - sel.z);
      if (ballDist < 5.5) {
        let contestRival: AthleteState | null = null;
        let contestRivalBallDist = 3.8;
        for (const r of this.athletes) {
          if (r.faction === faction || r.benchedTimer > 0 || r.knockdownTimer > 0) continue;
          const dRB = Math.hypot(r.x - this.ball.x, r.z - this.ball.z);
          const dSR = Math.hypot(r.x - sel.x, r.z - sel.z);
          if (dRB < contestRivalBallDist && dSR < 4.8) {
            contestRivalBallDist = dRB;
            contestRival = r;
          }
        }

        if (contestRival) {
          const rdx = contestRival.x - sel.x;
          const rdz = contestRival.z - sel.z;
          const rDist = Math.hypot(rdx, rdz) || 1;

          if (m.aiSignatureCooldown <= 0 && sel.actionPhase === 'none') {
            const skill = this.shouldStartMatchupSkill(sel, contestRival);
            if (skill) {
              inp.moveX = rdx / rDist;
              inp.moveZ = rdz / rDist;
              inp.action2Down = true;
              m.aiIntent = 'charge_skill';
              m.aiDesiredSkill = skill;
              m.aiTargetId = contestRival.id;
              return inp;
            }
          }

          if (
            m.aiClashCooldown <= 0 &&
            sel.actionPhase === 'none' &&
            rDist <= TUNING.STANDARD_REACH + 0.45 &&
            contestRival.actionType !== 'brace' &&
            (rpsBeats(faction, contestRival.faction) || contestRival.actionPhase === 'recovery')
          ) {
            inp.moveX = rdx / rDist;
            inp.moveZ = rdz / rDist;
            inp.action2Down = true;
            m.aiIntent = 'tap_clash';
            m.aiTargetId = contestRival.id;
            return inp;
          }
        }
      }

      return inp;
    }

    // === 5. TEAMMATE HAS BALL (Fallback movement if not selected carrier) ===
    if (carrier.faction === faction) {
      const openGoal = getGoalCenter(m.aiAttackGoal ?? this.pickBestAttackGoal(faction, sel.x, sel.z));
      const dx = openGoal.x - sel.x;
      const dz = openGoal.z - sel.z;
      const d = Math.hypot(dx, dz) || 1;
      inp.moveX = dx / d;
      inp.moveZ = dz / d;
      return inp;
    }

    // === 6. RIVAL HAS BALL (Press, Third-Party Turnover Readiness, or Purposeful Matchup Skill) ===
    const myGoal = getGoalCenter(faction);
    const otherRivalFaction = FACTIONS.find((f) => f !== faction && f !== carrier.faction)!;
    const otherRivalGoal = getGoalCenter(otherRivalFaction);

    const distCarrierToMyGoal = Math.hypot(carrier.x - myGoal.x, carrier.z - myGoal.z);
    const distCarrierToOtherGoal = Math.hypot(carrier.x - otherRivalGoal.x, carrier.z - otherRivalGoal.z);
    const distSelToCarrier = Math.hypot(carrier.x - sel.x, carrier.z - sel.z);

    // Check if the two rivals are attacking each other far from our goal
    const rivalAttackingOtherRival =
      distCarrierToOtherGoal + 6.0 < distCarrierToMyGoal && distCarrierToMyGoal > 24.0;
    if (rivalAttackingOtherRival) {
      let otherRivalPressing = false;
      for (const r of this.athletes) {
        if (r.faction === otherRivalFaction && r.role !== 'gk' && r.benchedTimer <= 0) {
          if (Math.hypot(r.x - carrier.x, r.z - carrier.z) < 7.5) {
            otherRivalPressing = true;
            break;
          }
        }
      }
      if (otherRivalPressing && distSelToCarrier > 8.5) {
        // Let the two rivals fight over the ball while staying poised on the midfield turnover side!
        const poachX = carrier.x * 0.55 + myGoal.x * 0.15;
        const poachZ = carrier.z * 0.55 + myGoal.z * 0.15;
        const pdx = poachX - sel.x;
        const pdz = poachZ - sel.z;
        const pd = Math.hypot(pdx, pdz) || 1;
        inp.moveX = pdx / pd;
        inp.moveZ = pdz / pd;
        return inp;
      }
    }

    // Press the rival carrier directly (slightly leading their movement)
    const leadX = carrier.x + carrier.vx * 0.12;
    const leadZ = carrier.z + carrier.vz * 0.12;
    const dx = leadX - sel.x;
    const dz = leadZ - sel.z;
    const dist = Math.hypot(dx, dz) || 1;
    inp.moveX = dx / dist;
    inp.moveZ = dz / dist;

    // Respect restart protection zone
    if (
      this.restartProtectionTimer > 0 &&
      this.restartFaction === carrier.faction &&
      Math.hypot(carrier.x - this.restartCenterX, carrier.z - this.restartCenterZ) <=
        TUNING.RESTART_ZONE_RADIUS
    ) {
      return inp;
    }

    if (sel.actionPhase !== 'none') return inp;

    // Evaluate purposeful matchup skill, poke, or standard clash with realistic reaction delay
    const cdx = carrier.x - sel.x;
    const cdz = carrier.z - sel.z;
    const cDist = Math.hypot(cdx, cdz) || 1;

    // Also check if another rival near the ball is actively committing against us (e.g. for Reversals)
    let skillCandidate: AthleteState = carrier;
    for (const r of this.athletes) {
      if (r.faction === faction || r.benchedTimer > 0 || r.knockdownTimer > 0) continue;
      if (r.actionType !== 'none' && Math.hypot(r.x - sel.x, r.z - sel.z) < 8.0) {
        const s = this.shouldStartMatchupSkill(sel, r);
        if (s) {
          skillCandidate = r;
          break;
        }
      }
    }

    const candDx = skillCandidate.x - sel.x;
    const candDz = skillCandidate.z - sel.z;
    const candDist = Math.hypot(candDx, candDz) || 1;

    if (candDist < 14.5) {
      if (m.aiPendingClashDelay < 0) {
        m.aiPendingClashDelay =
          TUNING.AI_REACTION_DELAY_MIN +
          this.rand() * (TUNING.AI_REACTION_DELAY_MAX - TUNING.AI_REACTION_DELAY_MIN);
      } else {
        m.aiPendingClashDelay -= dt;
        if (m.aiPendingClashDelay <= 0) {
          m.aiPendingClashDelay = -1;

          // 1. Purposeful matchup skill (only if timing window fits & opening is real!)
          if (m.aiSignatureCooldown <= 0) {
            const skill = this.shouldStartMatchupSkill(sel, skillCandidate);
            if (skill) {
              inp.moveX = candDx / candDist;
              inp.moveZ = candDz / candDist;
              inp.action2Down = true;
              m.aiIntent = 'charge_skill';
              m.aiDesiredSkill = skill;
              m.aiTargetId = skillCandidate.id;
              return inp;
            }
          }

          // 2. Fast Poke to strip exposed ball cleanly (0.05s windup)
          const ballDist = Math.hypot(this.ball.x - sel.x, this.ball.z - sel.z);
          if (m.aiPokeCooldown <= 0 && ballDist <= TUNING.POKE_REACH + 0.55) {
            const bdx = this.ball.x - sel.x;
            const bdz = this.ball.z - sel.z;
            const bd = Math.hypot(bdx, bdz) || 1;
            inp.moveX = bdx / bd;
            inp.moveZ = bdz / bd;
            inp.action1Pressed = true;
            m.aiPokeCooldown = TUNING.AI_POKE_COOLDOWN;
            return inp;
          }

          // 3. Explicit Standard Clash Tap (releases on next tick, never morphs into charge!)
          if (
            m.aiClashCooldown <= 0 &&
            cDist <= TUNING.STANDARD_REACH + 0.55 &&
            carrier.actionType !== 'brace'
          ) {
            const carrierFacingMe =
              (carrier.facingX * -cdx + carrier.facingZ * -cdz) / cDist > 0.45;
            const favorableOrUnanswered =
              rpsBeats(faction, carrier.faction) || !carrierFacingMe || carrier.actionPhase === 'recovery';
            if (favorableOrUnanswered) {
              inp.moveX = cdx / cDist;
              inp.moveZ = cdz / cDist;
              inp.action2Down = true;
              m.aiIntent = 'tap_clash';
              m.aiTargetId = carrier.id;
              return inp;
            }
          }
        }
      }
    } else {
      m.aiPendingClashDelay = -1;
    }

    return inp;
  }

  private resolveAthleteSeparation(): void {
    const n = this.athletes.length;
    for (let i = 0; i < n; i++) {
      const a = this.athletes[i];
      if (a.benchedTimer > 0) continue;
      const ra = a.role === 'gk' ? TUNING.GK_RADIUS : TUNING.ATHLETE_RADIUS;

      for (let j = i + 1; j < n; j++) {
        const b = this.athletes[j];
        if (b.benchedTimer > 0) continue;
        const rb = b.role === 'gk' ? TUNING.GK_RADIUS : TUNING.ATHLETE_RADIUS;

        const dx = b.x - a.x;
        const dz = b.z - a.z;
        const dist = Math.hypot(dx, dz);
        const minDist = ra + rb;
        if (dist < minDist && dist > 0.0001) {
          const overlap = (minDist - dist) * 0.5;
          const nx = dx / dist;
          const nz = dz / dist;
          a.x -= nx * overlap;
          a.z -= nz * overlap;
          b.x += nx * overlap;
          b.z += nz * overlap;
        }
      }
    }

    // Re-clamp inside hex walls after separation so nobody clips outside walls
    for (const a of this.athletes) {
      if (a.benchedTimer > 0) continue;
      const r = a.role === 'gk' ? TUNING.GK_RADIUS : TUNING.ATHLETE_RADIUS;
      const c = clampInsideHexPitch(a.x, a.z, r);
      a.x = c.x;
      a.z = c.z;
    }
  }

  private enforceRestartZonePerimeter(): void {
    if (this.restartProtectionTimer <= 0 || !this.restartFaction) return;

    for (const a of this.athletes) {
      if (a.benchedTimer > 0 || a.faction === this.restartFaction) continue;
      const dx = a.x - this.restartCenterX;
      const dz = a.z - this.restartCenterZ;
      const dist = Math.hypot(dx, dz);
      const minDist = TUNING.RESTART_ZONE_RADIUS + TUNING.ATHLETE_RADIUS;
      if (dist < minDist) {
        const nx = dist > 0.001 ? dx / dist : 1;
        const nz = dist > 0.001 ? dz / dist : 0;
        a.x = this.restartCenterX + nx * minDist;
        a.z = this.restartCenterZ + nz * minDist;
        const clamped = clampInsideHexPitch(a.x, a.z, TUNING.ATHLETE_RADIUS);
        a.x = clamped.x;
        a.z = clamped.z;
      }
    }
  }

  /**
   * Ties Paper's Fold & Wrap bait strictly to a specific missed attack from the locked Scissors rival!
   */
  private updatePaperBaitTracking(): void {
    for (const paper of this.athletes) {
      if (paper.faction !== 'paper' || paper.benchedTimer > 0 || paper.knockdownTimer > 0) {
        continue;
      }

      const paperEvadingOrBaiting =
        paper.paperEvadeTimer > 0 ||
        paper.paperBaitTimer > 0 ||
        (paper.chargingHoldSec > 0 && paper.chargeLockedSkill === 'fold_wrap');
      if (!paperEvadingOrBaiting) continue;

      for (const rival of this.athletes) {
        if (rival.faction !== 'scissors' || rival.benchedTimer > 0) continue;
        // If Paper has a locked target during charge, tie bait to that locked Scissors!
        if (paper.chargeLockedTargetId && paper.chargeLockedTargetId !== rival.id) continue;

        if (
          rival.actionType === 'standard_clash' ||
          rival.actionType === 'cross_cut' ||
          rival.actionType === 'cut_lane'
        ) {
          if (rival.actionPhase === 'recovery' && !rival.actionCommittedHit && rival.actionId > 0) {
            const dist = Math.hypot(rival.x - paper.x, rival.z - paper.z);
            if (dist <= TUNING.PAPER_BAIT_DETECT_RADIUS) {
              rival.baitedByPaperId = paper.id;
              rival.baitedActionId = rival.actionId;
              rival.baitedExpireTimer = TUNING.PAPER_BAIT_MEMORY_SEC;
            }
          }
        }
      }
    }
  }

  /**
   * SCISSORS -> PAPER: CUT THE LANE
   * Physically crosses a live ground pass originating from the locked Paper athlete.
   * Grants a controllable first touch in the direction of the cut! Never benches.
   */
  private resolveCutTheLaneInterceptions(): void {
    if (this.ball.carrierId !== null) return;
    if (!this.ball.isGroundPass) return;
    if (this.ball.livePassOriginFaction !== 'paper' || !this.ball.livePassOriginAthleteId) return;
    if (this.ball.y > TUNING.BALL_PICKUP_HEIGHT_MAX) return;

    // Collect all Scissors athletes physically crossing the live ball's segment during active Cut the Lane
    const interceptors: Array<{ athlete: AthleteState; distSq: number }> = [];
    const maxRSq = TUNING.CUT_LANE_INTERCEPT_RADIUS * TUNING.CUT_LANE_INTERCEPT_RADIUS;

    for (const a of this.athletes) {
      if (
        a.faction !== 'scissors' ||
        a.benchedTimer > 0 ||
        a.actionType !== 'cut_lane' ||
        a.actionPhase !== 'active' ||
        a.actionCommittedHit
      ) {
        continue;
      }
      // Strictly locked Paper athlete's ground pass only!
      if (a.actionTargetId !== this.ball.livePassOriginAthleteId) continue;

      const dSq = pointToSegmentDistSq(
        a.x,
        a.z,
        this.ball.prevX,
        this.ball.prevZ,
        this.ball.x,
        this.ball.z,
      );
      if (dSq <= maxRSq) {
        interceptors.push({ athlete: a, distSq: dSq });
      }
    }

    if (interceptors.length === 0) return;

    // Order-independent pick: closest physical crossing to the ball path
    interceptors.sort((a, b) => a.distSq - b.distSq || a.athlete.id.localeCompare(b.athlete.id));
    const winner = interceptors[0].athlete;

    winner.actionCommittedHit = true;
    // Controllable first touch in the direction of the cut!
    const dirX = winner.actionDirX;
    const dirZ = winner.actionDirZ;
    winner.actionType = 'none';
    winner.actionPhase = 'none';
    winner.actionTimer = 0;
    winner.actionTargetId = null;
    winner.facingX = dirX;
    winner.facingZ = dirZ;
    winner.vx = dirX * TUNING.CUT_LANE_FIRST_TOUCH_SPEED;
    winner.vz = dirZ * TUNING.CUT_LANE_FIRST_TOUCH_SPEED;

    this.ball.carrierId = winner.id;
    this.ball.lastTouchFaction = winner.faction;
    this.ball.lastTouchAthleteId = winner.id;
    this.ball.passTargetId = null;
    this.ball.passLockTimer = 0;
    this.ball.isGroundPass = false;
    this.ball.livePassOriginFaction = null;
    this.ball.livePassOriginAthleteId = null;
    this.ball.x = winner.x + dirX * TUNING.BALL_DRIBBLE_OFFSET;
    this.ball.z = winner.z + dirZ * TUNING.BALL_DRIBBLE_OFFSET;
    this.ball.prevX = this.ball.x;
    this.ball.prevZ = this.ball.z;
    this.ball.y = TUNING.BALL_RADIUS;
    this.ball.vx = winner.vx;
    this.ball.vz = winner.vz;
    this.ball.vy = 0;

    if (winner.role !== 'gk') {
      const mgr = this.managers.scissors;
      this.clearManagerCharge(mgr, this.athletesById.get(mgr.selectedAthleteId) ?? null);
      mgr.selectedAthleteId = winner.id;
      mgr.aimX = dirX;
      mgr.aimZ = dirZ;
    }

    this.emitEvent({
      kind: 'clash_intercept',
      x: winner.x,
      z: winner.z,
      faction: 'scissors',
      loserFaction: 'paper',
      actionType: 'cut_lane',
      label: `SCISSORS ${MATCHUP_SKILLS.cut_lane.name.toUpperCase()} — INTERCEPTED`,
    });
  }

  private resolvePokes(): void {
    for (const a of this.athletes) {
      if (a.benchedTimer > 0 || a.actionType !== 'poke' || a.actionPhase !== 'active') continue;
      if (a.actionCommittedHit) continue;

      if (
        this.restartProtectionTimer > 0 &&
        this.restartFaction &&
        this.restartFaction !== a.faction &&
        Math.hypot(this.ball.x - this.restartCenterX, this.ball.z - this.restartCenterZ) <=
          TUNING.RESTART_ZONE_RADIUS
      ) {
        continue;
      }

      const dx = this.ball.x - a.x;
      const dz = this.ball.z - a.z;
      const dist = Math.hypot(dx, dz);
      if (dist > TUNING.POKE_REACH + TUNING.BALL_RADIUS) continue;

      const dot = dist > 0.001 ? (dx / dist) * a.actionDirX + (dz / dist) * a.actionDirZ : 1;
      if (dot < TUNING.POKE_ARC_DOT) continue;

      const prevCarrier = this.ball.carrierId ? this.athletesById.get(this.ball.carrierId) : null;
      if (prevCarrier && prevCarrier.faction === a.faction) continue;

      a.actionCommittedHit = true;
      if (prevCarrier) {
        prevCarrier.stealCooldown = TUNING.BALL_STEAL_COOLDOWN * 2.2;
      }
      this.ball.carrierId = null;
      this.ball.passTargetId = null;
      this.ball.passLockTimer = 0;
      this.ball.isGroundPass = false;
      this.ball.livePassOriginFaction = null;
      this.ball.livePassOriginAthleteId = null;
      this.ball.lastTouchFaction = a.faction;
      this.ball.lastTouchAthleteId = a.id;
      this.ball.vx = a.actionDirX * TUNING.POKE_BALL_IMPULSE;
      this.ball.vz = a.actionDirZ * TUNING.POKE_BALL_IMPULSE;
      this.ball.vy = 1.6;
    }
  }

  private updateBallPhysics(dt: number, allowScoringAndPickup: boolean): void {
    this.ball.prevX = this.ball.x;
    this.ball.prevZ = this.ball.z;

    if (this.ball.passLockTimer > 0) {
      this.ball.passLockTimer = Math.max(0, this.ball.passLockTimer - dt);
      if (this.ball.passLockTimer === 0) this.ball.passTargetId = null;
    }

    const carrier = this.ball.carrierId ? this.athletesById.get(this.ball.carrierId) ?? null : null;
    if (carrier) {
      if (carrier.benchedTimer > 0 || carrier.knockdownTimer > 0) {
        this.ball.carrierId = null;
      } else {
        this.ball.x = carrier.x + carrier.facingX * TUNING.BALL_DRIBBLE_OFFSET;
        this.ball.z = carrier.z + carrier.facingZ * TUNING.BALL_DRIBBLE_OFFSET;
        this.ball.y = TUNING.BALL_RADIUS;
        this.ball.vx = carrier.vx;
        this.ball.vz = carrier.vz;
        this.ball.vy = 0;
        this.ball.isGroundPass = false;
        this.ball.livePassOriginFaction = null;
        this.ball.livePassOriginAthleteId = null;
        this.ball.lastTouchFaction = carrier.faction;
        this.ball.lastTouchAthleteId = carrier.id;
        return;
      }
    }

    this.ball.x += this.ball.vx * dt;
    this.ball.z += this.ball.vz * dt;
    this.ball.y += this.ball.vy * dt;

    if (this.ball.y > TUNING.BALL_RADIUS) {
      this.ball.vy -= TUNING.BALL_GRAVITY * dt;
    }

    if (this.ball.y <= TUNING.BALL_RADIUS) {
      this.ball.y = TUNING.BALL_RADIUS;
      if (this.ball.vy < -1.5) {
        this.ball.vy = -this.ball.vy * TUNING.BALL_GROUND_BOUNCE;
      } else {
        this.ball.vy = 0;
      }
      const drag = Math.exp(-TUNING.BALL_GROUND_FRICTION * dt);
      this.ball.vx *= drag;
      this.ball.vz *= drag;
    } else {
      const airDrag = Math.exp(-0.35 * dt);
      this.ball.vx *= airDrag;
      this.ball.vz *= airDrag;
    }

    // Expire live ground pass once ball slows below rolling pass threshold
    if (this.ball.isGroundPass && Math.hypot(this.ball.vx, this.ball.vz) < TUNING.PASS_MIN_LIVE_SPEED) {
      this.ball.isGroundPass = false;
      this.ball.livePassOriginFaction = null;
      this.ball.livePassOriginAthleteId = null;
    }

    const col = resolveBallPitchCollision(this.ball);
    if (col.hitWallEdge >= 0) {
      this.ball.lastWallHitEdge = col.hitWallEdge;
      this.ball.lastWallHitTimer = 0.35;
      this.emitEvent({
        kind: 'wall_bank',
        x: this.ball.x,
        z: this.ball.z,
        wallEdge: col.hitWallEdge,
      });
    }

    if (allowScoringAndPickup && col.scoredGoalFaction !== null) {
      this.handleGoalScored(col.scoredGoalFaction);
      return;
    }

    if (!allowScoringAndPickup) return;

    // Check Scissors -> Paper: Cut the Lane physical ground-pass interception BEFORE generic pickup!
    this.resolveCutTheLaneInterceptions();
    if (this.ball.carrierId !== null) return;

    // Loose ball pickup (order-independent: closest eligible athlete wins)
    if (this.ball.y <= TUNING.BALL_PICKUP_HEIGHT_MAX) {
      let bestPicker: AthleteState | null = null;
      let bestDist = Infinity;

      for (const a of this.athletes) {
        if (
          a.benchedTimer > 0 ||
          a.knockdownTimer > 0 ||
          a.staggerTimer > 0 ||
          a.stealCooldown > 0
        ) {
          continue;
        }
        if (a.actionPhase === 'windup' || a.actionPhase === 'active') continue;

        const r = a.role === 'gk' ? TUNING.BALL_PICKUP_RADIUS + 0.45 : TUNING.BALL_PICKUP_RADIUS;
        const d = Math.hypot(a.x - this.ball.x, a.z - this.ball.z);
        if (d <= r && (d < bestDist - 1e-4 || (Math.abs(d - bestDist) <= 1e-4 && bestPicker && a.id < bestPicker.id))) {
          bestDist = d;
          bestPicker = a;
        }
      }

      if (bestPicker) {
        const wasPassToMe =
          this.ball.passTargetId === bestPicker.id ||
          (this.ball.lastTouchFaction === bestPicker.faction &&
            this.ball.lastTouchAthleteId !== bestPicker.id);

        this.ball.carrierId = bestPicker.id;
        this.ball.lastTouchFaction = bestPicker.faction;
        this.ball.lastTouchAthleteId = bestPicker.id;
        this.ball.passTargetId = null;
        this.ball.passLockTimer = 0;
        this.ball.isGroundPass = false;
        this.ball.livePassOriginFaction = null;
        this.ball.livePassOriginAthleteId = null;

        if (bestPicker.role !== 'gk') {
          const mgr = this.managers[bestPicker.faction];
          if (wasPassToMe || mgr.selectedAthleteId !== bestPicker.id) {
            this.clearManagerCharge(mgr, this.athletesById.get(mgr.selectedAthleteId) ?? null);
            mgr.selectedAthleteId = bestPicker.id;
          } else {
            // Gaining ball on already-selected athlete cancels charge immediately
            this.clearManagerCharge(mgr, bestPicker);
          }
        }
      }
    }
  }

  private handleGoalScored(concedingFaction: FactionId): void {
    let scorer: FactionId;
    if (this.ball.lastTouchFaction && this.ball.lastTouchFaction !== concedingFaction) {
      scorer = this.ball.lastTouchFaction;
    } else {
      let bestF: FactionId = FACTIONS.find((f) => f !== concedingFaction)!;
      let bestD = Infinity;
      for (const a of this.athletes) {
        if (a.faction === concedingFaction || a.benchedTimer > 0) continue;
        const d = Math.hypot(a.x - this.ball.x, a.z - this.ball.z);
        if (d < bestD) {
          bestD = d;
          bestF = a.faction;
        }
      }
      scorer = bestF;
    }

    this.scores[scorer] += 1;
    this.lastGoalScorer = scorer;
    this.lastGoalConceder = concedingFaction;
    this.phase = 'goal_celebration';
    this.phaseTimer = TUNING.GOAL_CELEBRATION_SEC;
    this.clearRestartProtection();

    const gCenter = getGoalCenter(concedingFaction);
    this.emitEvent({
      kind: 'goal',
      x: gCenter.x,
      z: gCenter.z,
      faction: scorer,
      loserFaction: concedingFaction,
      label: `GOAL! ${FACTION_META[scorer].name.toUpperCase()} SCORES ON ${FACTION_META[concedingFaction].name.toUpperCase()}`,
    });
  }

  private setupConcedingRestart(concedingFaction: FactionId): void {
    const anchor = getRestartAnchor(concedingFaction);
    this.restartFaction = concedingFaction;
    this.restartProtectionTimer = TUNING.RESTART_PROTECTION_SEC;
    this.restartCenterX = anchor.x;
    this.restartCenterZ = anchor.z;

    for (const f of FACTIONS) {
      const m = this.managers[f];
      this.clearManagerCharge(m, this.athletesById.get(m.selectedAthleteId) ?? null);
    }

    for (const a of this.athletes) {
      if (a.benchedTimer > 0) continue;
      a.x = a.homeX;
      a.z = a.homeZ;
      a.vx = 0;
      a.vz = 0;
      a.knockdownTimer = 0;
      a.staggerTimer = 0;
      a.actionType = 'none';
      a.actionPhase = 'none';
      a.actionTimer = 0;
      a.actionTargetId = null;
      a.chargingHoldSec = 0;
      a.chargeReady = false;
      a.chargeLockedTargetId = null;
      a.chargeLockedSkill = null;
      a.baitedByPaperId = null;
      a.baitedActionId = 0;

      if (a.faction !== concedingFaction) {
        const dx = a.x - anchor.x;
        const dz = a.z - anchor.z;
        const d = Math.hypot(dx, dz);
        if (d < TUNING.RESTART_ZONE_RADIUS + 2) {
          const nx = d > 0.001 ? dx / d : 1;
          const nz = d > 0.001 ? dz / d : 0;
          const c = clampInsideHexPitch(
            anchor.x + nx * (TUNING.RESTART_ZONE_RADIUS + 2.5),
            anchor.z + nz * (TUNING.RESTART_ZONE_RADIUS + 2.5),
            TUNING.ATHLETE_RADIUS,
          );
          a.x = c.x;
          a.z = c.z;
        }
      }
    }

    const starter =
      this.athletes.find(
        (a) => a.faction === concedingFaction && a.role === 'mid' && a.benchedTimer <= 0,
      ) ??
      this.athletes.find(
        (a) => a.faction === concedingFaction && a.role !== 'gk' && a.benchedTimer <= 0,
      );

    if (starter) {
      const edge = getGoalEdge(concedingFaction);
      starter.x = anchor.x;
      starter.z = anchor.z;
      starter.facingX = -edge.outNormalX;
      starter.facingZ = -edge.outNormalZ;
      this.ball.carrierId = starter.id;
      this.ball.x = starter.x + starter.facingX * TUNING.BALL_DRIBBLE_OFFSET;
      this.ball.z = starter.z + starter.facingZ * TUNING.BALL_DRIBBLE_OFFSET;
      this.ball.prevX = this.ball.x;
      this.ball.prevZ = this.ball.z;
      this.ball.y = TUNING.BALL_RADIUS;
      this.ball.vx = 0;
      this.ball.vy = 0;
      this.ball.vz = 0;
      this.ball.isGroundPass = false;
      this.ball.livePassOriginFaction = null;
      this.ball.livePassOriginAthleteId = null;
      this.ball.lastTouchFaction = concedingFaction;
      this.ball.lastTouchAthleteId = starter.id;
      this.managers[concedingFaction].selectedAthleteId = starter.id;
    } else {
      this.ball.carrierId = null;
      this.ball.x = anchor.x;
      this.ball.z = anchor.z;
      this.ball.prevX = anchor.x;
      this.ball.prevZ = anchor.z;
      this.ball.y = TUNING.BALL_RADIUS;
      this.ball.vx = 0;
      this.ball.vy = 0;
      this.ball.vz = 0;
      this.ball.isGroundPass = false;
      this.ball.livePassOriginFaction = null;
      this.ball.livePassOriginAthleteId = null;
    }
  }
}
