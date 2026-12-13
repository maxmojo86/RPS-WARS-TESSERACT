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
  isPressureSkill,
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
}

export function createEmptyInput(): ManagerInput {
  return {
    moveX: 0,
    moveZ: 0,
    action1Pressed: false,
    action2Down: false,
    switchPressed: false,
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
  private prngState = 1337;

  constructor(options: EngineOptions) {
    this.humanFactions = new Set(options.humanFactions);
    this.ball = this.createInitialBall();
    this.managers = this.createInitialManagers();
    this.resetMatch(options.humanFactions);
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
        aiSignatureCooldown: 1.5,
        aiPassTimer: 0.4,
        aiPendingClashDelay: -1,
        aiDesiredSkill: null,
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

  public resetMatch(humanFactions?: FactionId[]): void {
    if (humanFactions) {
      this.humanFactions = new Set(humanFactions);
    }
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

  public findBestOutfielderForBall(faction: FactionId, excludeId: string | null): AthleteState | null {
    let best: AthleteState | null = null;
    let bestScore = Infinity;

    for (const a of this.athletes) {
      if (a.faction !== faction || a.role === 'gk' || a.benchedTimer > 0) continue;
      if (excludeId && a.id === excludeId) continue;

      const dist = Math.hypot(a.x - this.ball.x, a.z - this.ball.z);
      const statusPenalty =
        a.knockdownTimer > 0 ? 18 : a.actionPhase === 'recovery' ? 4 : 0;
      const score = dist + statusPenalty;
      if (score < bestScore) {
        bestScore = score;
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

  public executePass(carrier: AthleteState, aimX: number, aimZ: number): void {
    if (this.ball.carrierId !== carrier.id) return;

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

    this.ball.carrierId = null;
    this.ball.lastTouchFaction = carrier.faction;
    this.ball.lastTouchAthleteId = carrier.id;
    this.ball.passTargetId = targetMate ? targetMate.id : null;
    this.ball.passLockTimer = targetMate ? TUNING.PASS_LOCK_DURATION : 0;
    // Track live ground pass origin for Scissors -> Paper Cut the Lane!
    this.ball.isGroundPass = true;
    this.ball.livePassOriginFaction = carrier.faction;
    this.ball.livePassOriginAthleteId = carrier.id;

    this.ball.x = carrier.x + dirX * (TUNING.BALL_DRIBBLE_OFFSET + 0.35);
    this.ball.z = carrier.z + dirZ * (TUNING.BALL_DRIBBLE_OFFSET + 0.35);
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

  public executeShoot(carrier: AthleteState, aimX: number, aimZ: number): void {
    if (this.ball.carrierId !== carrier.id) return;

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

    this.ball.carrierId = null;
    this.ball.lastTouchFaction = carrier.faction;
    this.ball.lastTouchAthleteId = carrier.id;
    this.ball.passTargetId = null;
    this.ball.passLockTimer = 0;
    // Shots are NOT ground passes (cannot be claimed by Cut the Lane!)
    this.ball.isGroundPass = false;
    this.ball.livePassOriginFaction = null;
    this.ball.livePassOriginAthleteId = null;

    this.ball.x = carrier.x + dirX * (TUNING.BALL_DRIBBLE_OFFSET + 0.45);
    this.ball.z = carrier.z + dirZ * (TUNING.BALL_DRIBBLE_OFFSET + 0.45);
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

  private updateTeammateAI(a: AthleteState, dt: number): void {
    const busy = this.advanceAthleteActionAndStatus(a, dt);
    if (busy) return;

    const carrier = this.ball.carrierId ? this.athletesById.get(this.ball.carrierId) ?? null : null;
    const myTeamHasBall = carrier?.faction === a.faction;
    const myGoal = getGoalCenter(a.faction);

    let targetX = a.homeX;
    let targetZ = a.homeZ;

    if (this.ball.passTargetId === a.id && !this.ball.carrierId) {
      targetX = this.ball.x + this.ball.vx * 0.22;
      targetZ = this.ball.z + this.ball.vz * 0.22;
    } else if (myTeamHasBall && carrier) {
      const bestRivalGoal = this.pickBestAttackGoal(a.faction, carrier.x, carrier.z);
      const goalPos = getGoalCenter(bestRivalGoal);

      if (a.role === 'fwd') {
        const lateralSpread = (a.squadIndex - 9) * 7.2;
        const gx = goalPos.x - a.homeX;
        const gz = goalPos.z - a.homeZ;
        const gLen = Math.hypot(gx, gz) || 1;
        const perpX = -gz / gLen;
        const perpZ = gx / gLen;
        targetX = a.homeX * 0.35 + goalPos.x * 0.55 + perpX * lateralSpread;
        targetZ = a.homeZ * 0.35 + goalPos.z * 0.55 + perpZ * lateralSpread;
      } else if (a.role === 'mid') {
        targetX = a.homeX * 0.55 + this.ball.x * 0.35 + goalPos.x * 0.1;
        targetZ = a.homeZ * 0.55 + this.ball.z * 0.35 + goalPos.z * 0.1;
      } else {
        targetX = a.homeX * 0.72 + this.ball.x * 0.28;
        targetZ = a.homeZ * 0.72 + this.ball.z * 0.28;
      }

      const dCarrier = Math.hypot(targetX - carrier.x, targetZ - carrier.z);
      if (dCarrier < 7.5 && dCarrier > 0.1) {
        targetX += ((targetX - carrier.x) / dCarrier) * (7.5 - dCarrier);
        targetZ += ((targetZ - carrier.z) / dCarrier) * (7.5 - dCarrier);
      }
    } else {
      const distBallToMyGoal = Math.hypot(this.ball.x - myGoal.x, this.ball.z - myGoal.z);
      if (a.role === 'def') {
        const weight = distBallToMyGoal < 24 ? 0.45 : 0.25;
        targetX = a.homeX * (1 - weight) + this.ball.x * weight;
        targetZ = a.homeZ * (1 - weight) + this.ball.z * weight;
      } else if (a.role === 'mid') {
        targetX = a.homeX * 0.52 + this.ball.x * 0.48;
        targetZ = a.homeZ * 0.52 + this.ball.z * 0.48;
      } else {
        targetX = a.homeX * 0.65 + this.ball.x * 0.35;
        targetZ = a.homeZ * 0.65 + this.ball.z * 0.35;
      }
    }

    const clampedTarget = clampInsideHexPitch(targetX, targetZ, TUNING.ATHLETE_RADIUS + 2.2);
    const dx = clampedTarget.x - a.x;
    const dz = clampedTarget.z - a.z;
    const dist = Math.hypot(dx, dz);
    const maxSpeed = TUNING.OUTFIELD_SPEED * TUNING.AI_OUTFIELD_SPEED_MULT;

    let tvx = 0;
    let tvz = 0;
    if (dist > 0.5) {
      const sp = Math.min(maxSpeed, dist * 4.5);
      tvx = (dx / dist) * sp;
      tvz = (dz / dist) * sp;
    }

    const blend = 1 - Math.exp(-10 * dt);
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
    const attackGoal = getGoalCenter(this.pickBestAttackGoal(carrier.faction, carrier.x, carrier.z));
    const carrierDistGoal = Math.hypot(attackGoal.x - carrier.x, attackGoal.z - carrier.z);
    let best: AthleteState | null = null;
    let bestScore = -Infinity;

    for (const mate of this.athletes) {
      if (
        mate.faction !== carrier.faction ||
        mate.id === carrier.id ||
        mate.role === 'gk' ||
        mate.benchedTimer > 0 ||
        mate.knockdownTimer > 0
      ) {
        continue;
      }
      const d = Math.hypot(mate.x - carrier.x, mate.z - carrier.z);
      if (d < 6 || d > 28) continue;

      const mateDistGoal = Math.hypot(attackGoal.x - mate.x, attackGoal.z - mate.z);
      const progress = carrierDistGoal - mateDistGoal;
      const nearestRival = this.findNearestRival(mate);
      const openness = nearestRival ? Math.hypot(nearestRival.x - mate.x, nearestRival.z - mate.z) : 12;
      const score = progress * 1.1 + Math.min(openness, 10) * 1.3;
      if (score > bestScore) {
        bestScore = score;
        best = mate;
      }
    }
    return best;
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

  /**
   * AI Managers use the exact same ManagerInput & matchup skill rules as humans:
   * - Use Pressure moves against favourable matchups
   * - Attempt Reversals in response to readable commitments (with reaction delay so humans can bait!)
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

    // Auto-switch off-ball AI to closest outfielder
    if (!hasBall && !m.holdStartedWithoutBall && m.aiReactionTimer <= 0) {
      const closest = this.findBestOutfielderForBall(faction, null);
      if (closest && closest.id !== sel.id) {
        const dSel = Math.hypot(sel.x - this.ball.x, sel.z - this.ball.z);
        const dClosest = Math.hypot(closest.x - this.ball.x, closest.z - this.ball.z);
        if (dClosest + 2.5 < dSel) {
          inp.switchPressed = true;
          m.aiReactionTimer = TUNING.AI_REACTION_DELAY_MIN;
          return inp;
        }
      }
    }

    if (hasBall) {
      const targetGoalFaction = this.pickBestAttackGoal(faction, sel.x, sel.z);
      const goal = getGoalCenter(targetGoalFaction);
      const dx = goal.x - sel.x;
      const dz = goal.z - sel.z;
      const distGoal = Math.hypot(dx, dz) || 1;
      const gx = dx / distGoal;
      const gz = dz / distGoal;

      inp.moveX = gx;
      inp.moveZ = gz;

      const rival = this.findNearestRival(sel);
      const distRival = rival ? Math.hypot(rival.x - sel.x, rival.z - sel.z) : 99;

      if (distGoal < TUNING.AI_SHOOT_RANGE && distRival > 3.2) {
        inp.action2Down = true;
        return inp;
      }

      if (m.aiPassTimer <= 0 && (distRival < 6.5 || this.rand() < 0.06)) {
        const mate = this.findOpenTeammate(sel);
        if (mate) {
          const mx = mate.x - sel.x;
          const mz = mate.z - sel.z;
          const md = Math.hypot(mx, mz) || 1;
          inp.moveX = mx / md;
          inp.moveZ = mz / md;
          inp.action1Pressed = true;
          m.aiPassTimer = TUNING.AI_PASS_DECISION_INTERVAL + this.rand() * 0.4;
          return inp;
        }
      }

      if (rival && distRival < 6.5) {
        const rx = rival.x - sel.x;
        const rz = rival.z - sel.z;
        const sideSign = rx * gz - rz * gx >= 0 ? -1 : 1;
        inp.moveX = gx * 0.72 + -gz * sideSign * 0.68;
        inp.moveZ = gz * 0.72 + gx * sideSign * 0.68;
      }

      return inp;
    }

    // DEFENDING / CONTESTING BALL
    const carrier = this.ball.carrierId ? this.athletesById.get(this.ball.carrierId) ?? null : null;
    const focusRival =
      carrier && carrier.faction !== faction ? carrier : this.findNearestRival(sel);

    const tx = focusRival ? focusRival.x : this.ball.x + this.ball.vx * 0.15;
    const tz = focusRival ? focusRival.z : this.ball.z + this.ball.vz * 0.15;
    const dx = tx - sel.x;
    const dz = tz - sel.z;
    const dist = Math.hypot(dx, dz) || 1;

    inp.moveX = dx / dist;
    inp.moveZ = dz / dist;

    // If currently charging a locked matchup skill, steer execution & release at the right moment!
    if (m.holdStartedWithoutBall && m.prevAction2Down && !m.chargeCancelled) {
      const locked = m.lockedTargetId ? this.athletesById.get(m.lockedTargetId) : null;
      const skill = m.lockedSkill;
      if (!locked || !skill) {
        inp.action2Down = false;
        return inp;
      }

      const ldx = locked.x - sel.x;
      const ldz = locked.z - sel.z;
      const lDist = Math.hypot(ldx, ldz) || 1;
      const lx = ldx / lDist;
      const lz = ldz / lDist;

      // Steer execution based on the exact matchup skill!
      if (skill === 'fold_wrap') {
        if (m.holdDuration < TUNING.SIGNATURE_HOLD_MIN + 0.08) {
          // Hold + backstep away from Scissors to bait a whiff!
          inp.moveX = -lx;
          inp.moveZ = -lz;
          inp.action2Down = true;
          return inp;
        }
        // Release toward Scissors once baited or after brief hold
        if (locked.actionPhase === 'recovery' || m.holdDuration > 0.55) {
          inp.moveX = lx;
          inp.moveZ = lz;
          inp.action2Down = false;
          m.aiSignatureCooldown = TUNING.AI_SIGNATURE_COOLDOWN + this.rand() * 1.2;
          return inp;
        }
        inp.moveX = -lx;
        inp.moveZ = -lz;
        inp.action2Down = true;
        return inp;
      }

      if (skill === 'paper_wrap') {
        // Steer around Rock's flank before releasing!
        const sideSign = lx * locked.facingZ - lz * locked.facingX >= 0 ? 1 : -1;
        inp.moveX = lx * 0.45 + -lz * sideSign * 0.89;
        inp.moveZ = lz * 0.45 + lx * sideSign * 0.89;
        if (m.holdDuration >= TUNING.SIGNATURE_HOLD_MIN + 0.08) {
          inp.moveX = lx;
          inp.moveZ = lz;
          inp.action2Down = false;
          m.aiSignatureCooldown = TUNING.AI_SIGNATURE_COOLDOWN + this.rand() * 1.2;
          return inp;
        }
        inp.action2Down = true;
        return inp;
      }

      if (skill === 'cross_cut') {
        // Aim diagonally onto Rock's flank!
        const perpX = -lz;
        const perpZ = lx;
        inp.moveX = lx * 0.58 + perpX * 0.81;
        inp.moveZ = lz * 0.58 + perpZ * 0.81;
        if (m.holdDuration >= TUNING.SIGNATURE_HOLD_MIN + 0.05) {
          inp.action2Down = false;
          m.aiSignatureCooldown = TUNING.AI_SIGNATURE_COOLDOWN + this.rand() * 1.2;
          return inp;
        }
        inp.action2Down = true;
        return inp;
      }

      if (skill === 'cut_lane') {
        // Wait for Paper's live ground pass or dash across passing lane!
        if (
          this.ball.isGroundPass &&
          this.ball.livePassOriginAthleteId === locked.id &&
          m.holdDuration >= TUNING.SIGNATURE_HOLD_MIN
        ) {
          const bdx = this.ball.x + this.ball.vx * 0.14 - sel.x;
          const bdz = this.ball.z + this.ball.vz * 0.14 - sel.z;
          const bLen = Math.hypot(bdx, bdz) || 1;
          inp.moveX = bdx / bLen;
          inp.moveZ = bdz / bLen;
          inp.action2Down = false;
          m.aiSignatureCooldown = TUNING.AI_SIGNATURE_COOLDOWN + this.rand() * 1.2;
          return inp;
        }
        if (m.holdDuration > 0.65) {
          // Abort long hold
          inp.action2Down = false;
          m.aiSignatureCooldown = 1.4;
          return inp;
        }
        inp.action2Down = true;
        return inp;
      }

      // Shoulder Drive or Brace: aim toward locked rival and release once ready
      inp.moveX = lx;
      inp.moveZ = lz;
      if (m.holdDuration >= TUNING.SIGNATURE_HOLD_MIN + 0.05) {
        inp.action2Down = false;
        m.aiSignatureCooldown = TUNING.AI_SIGNATURE_COOLDOWN + this.rand() * 1.2;
      } else {
        inp.action2Down = true;
      }
      return inp;
    }

    // Decide whether to initiate a poke, standard clash, pressure skill, or reversal!
    if (focusRival && focusRival.faction !== faction && dist < 9.5) {
      const matchupSkill = getMatchupSkill(faction, focusRival.faction);
      const rivalCommitted =
        focusRival.actionType !== 'none' &&
        (focusRival.actionPhase === 'windup' ||
          focusRival.actionPhase === 'active' ||
          focusRival.actionPhase === 'recovery');

      if (m.aiPendingClashDelay < 0) {
        m.aiPendingClashDelay =
          TUNING.AI_REACTION_DELAY_MIN +
          this.rand() * (TUNING.AI_REACTION_DELAY_MAX - TUNING.AI_REACTION_DELAY_MIN);
      } else {
        m.aiPendingClashDelay -= dt;
        if (m.aiPendingClashDelay <= 0) {
          m.aiPendingClashDelay = -1;

          // Pressure move against favourable matchup OR Reversal in response to readable commitment!
          const wantPressure =
            matchupSkill !== null &&
            isPressureSkill(matchupSkill) &&
            m.aiSignatureCooldown <= 0 &&
            dist < 8.0 &&
            this.rand() < 0.42;
          const wantReversal =
            matchupSkill !== null &&
            !isPressureSkill(matchupSkill) &&
            m.aiSignatureCooldown <= 0 &&
            rivalCommitted &&
            dist < 6.8 &&
            this.rand() < 0.55;

          if (wantPressure || wantReversal) {
            inp.action2Down = true; // start charging locked matchup skill!
            return inp;
          }

          if (dist < TUNING.POKE_REACH + 0.8 && this.ball.carrierId === focusRival.id && this.rand() < 0.45) {
            inp.action1Pressed = true;
            return inp;
          }

          if (dist < 4.5 && this.ball.carrierId === focusRival.id) {
            // Short tap Standard Clash
            inp.action2Down = true;
            m.aiSignatureCooldown = Math.max(m.aiSignatureCooldown, 0.45);
            return inp;
          }
        }
      }
    } else {
      m.aiPendingClashDelay = -1;
    }

    // Release tap clash cleanly on next tick
    if (m.prevAction2Down && m.holdDuration < TUNING.SIGNATURE_HOLD_MIN && m.aiSignatureCooldown > 0.2) {
      inp.action2Down = false;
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
