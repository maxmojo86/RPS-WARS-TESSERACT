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
import { FACTIONS, FACTION_META, TUNING, type FactionId } from './tuning';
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
    // Deterministic LCG for AI decision variance (never used for clash outcomes!)
    this.prngState = (this.prngState * 1664525 + 1013904223) >>> 0;
    return this.prngState / 4294967296;
  }

  private createInitialBall(): BallState {
    return {
      x: 0,
      y: TUNING.BALL_RADIUS,
      z: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      carrierId: null,
      lastTouchFaction: null,
      lastTouchAthleteId: null,
      passTargetId: null,
      passLockTimer: 0,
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
        selectedAthleteId: `${f}_9`, // Central forward
        aimX: -edge.outNormalX,
        aimZ: -edge.outNormalZ,
        aimedGoalFaction: null,
        prevAction2Down: false,
        holdDuration: 0,
        holdStartedWithoutBall: false,
        aiReactionTimer: 0,
        aiSignatureCooldown: 1.5,
        aiPassTimer: 0.4,
        aiPendingClashDelay: -1,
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
          actionCommittedHit: false,
          actionId: 0,
          chargingHoldSec: 0,
          chargeReady: false,
          paperEvadeTimer: 0,
          paperEvadeCooldown: 0,
          paperEvadeDirX: 0,
          paperEvadeDirZ: 0,
          paperBaitTimer: 0,
          baitedByPaperId: null,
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

    // Update bench timers & recover benched athletes
    this.updateBenchTimers(dt);

    // Ensure every manager controls an available (non-benched, non-GK) outfielder
    for (const f of FACTIONS) {
      const m = this.managers[f];
      const sel = this.athletesById.get(m.selectedAthleteId);
      if (!sel || sel.benchedTimer > 0 || sel.role === 'gk') {
        const best = this.findBestOutfielderForBall(f, null);
        if (best) m.selectedAthleteId = best.id;
      }
    }

    // Gather effective manager inputs (human or AI manager)
    const activeInputs: Record<FactionId, ManagerInput> = {
      rock: createEmptyInput(),
      paper: createEmptyInput(),
      scissors: createEmptyInput(),
    };

    for (const f of FACTIONS) {
      const m = this.managers[f];
      if (m.isHuman) {
        const inp = humanInputs[f];
        if (inp) {
          activeInputs[f] = inp;
        }
      } else {
        activeInputs[f] = this.computeAIManagerInput(f, dt);
      }
    }

    // Process manager switches, aim updates, and action triggers
    for (const f of FACTIONS) {
      this.processManagerControls(f, activeInputs[f], dt);
    }

    // Advance all 33 athletes' movement & action state machines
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

    // Separate overlapping non-benched athletes gently
    this.resolveAthleteSeparation();

    // Enforce restart protection perimeter on rivals
    this.enforceRestartZonePerimeter();

    // Update Paper bait detection (detect rivals who whiffed a clash near Paper!)
    this.updatePaperBaitTracking(dt);

    // Resolve Pokes (stealing exposed ball)
    this.resolvePokes();

    // Resolve Clashes simultaneously from single frozen simulation snapshot!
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

    // Immediately auto-switch any manager whose selected athlete just got benched
    for (const f of FACTIONS) {
      const m = this.managers[f];
      const sel = this.athletesById.get(m.selectedAthleteId);
      if (!sel || sel.benchedTimer > 0) {
        const next = this.findBestOutfielderForBall(f, sel?.id ?? null);
        if (next) {
          m.selectedAthleteId = next.id;
          m.holdDuration = 0;
          m.holdStartedWithoutBall = false;
        }
      }
    }

    // Update ball physics, dribbling, pickups, wall banks, and goal detection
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

    // Update aimed rival goal highlight for HUD/3D indicators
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
          // Return athlete cleanly to defensive half on pitch
          const clamped = clampInsideHexPitch(a.homeX, a.homeZ, TUNING.ATHLETE_RADIUS + 1.5);
          a.x = clamped.x;
          a.z = clamped.z;
          a.vx = 0;
          a.vz = 0;
          a.knockdownTimer = 0;
          a.staggerTimer = 0;
          a.actionType = 'none';
          a.actionPhase = 'none';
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
      // Slight penalty if currently knocked down or mid-recovery
      const statusPenalty =
        a.knockdownTimer > 0 ? 18 : a.actionPhase === 'recovery' ? 4 : 0;
      const score = dist + statusPenalty;
      if (score < bestScore) {
        bestScore = score;
        best = a;
      }
    }

    // Fallback if all others excluded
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

    // 2. Switch button (Q): switch to outfielder best placed to reach ball.
    // Note: switching mid-attack NEVER cancels the old athlete's recovery or extends active window!
    if (input.switchPressed) {
      const candidate = this.findBestOutfielderForBall(
        faction,
        this.ball.carrierId === sel.id ? null : sel.id,
      );
      if (candidate && candidate.id !== sel.id) {
        // Clear any un-released charge on old athlete cleanly
        sel.chargingHoldSec = 0;
        sel.chargeReady = false;
        m.selectedAthleteId = candidate.id;
        m.holdDuration = 0;
        m.holdStartedWithoutBall = false;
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
        this.triggerAthleteAction(sel, 'poke', m.aimX, m.aimZ);
      }
    }

    // 4. Action 2 (K): Shoot on press with ball; without ball -> tap=Standard Clash, hold+release=Signature
    const action2JustPressed = input.action2Down && !m.prevAction2Down;
    const action2JustReleased = !input.action2Down && m.prevAction2Down;

    if (hasBall) {
      sel.chargingHoldSec = 0;
      sel.chargeReady = false;
      m.holdDuration = 0;
      m.holdStartedWithoutBall = false;
      if (action2JustPressed && canAct) {
        this.executeShoot(sel, m.aimX, m.aimZ);
      }
    } else {
      if (action2JustPressed) {
        m.holdDuration = 0;
        m.holdStartedWithoutBall = true;
      }

      if (input.action2Down && m.holdStartedWithoutBall) {
        const wasReady = m.holdDuration >= TUNING.SIGNATURE_HOLD_MIN;
        m.holdDuration = Math.min(TUNING.SIGNATURE_CHARGE_MAX, m.holdDuration + dt);
        sel.chargingHoldSec = m.holdDuration;
        sel.chargeReady = m.holdDuration >= TUNING.SIGNATURE_HOLD_MIN;

        if (!wasReady && sel.chargeReady && m.isHuman) {
          this.emitEvent({
            kind: 'sig_ready',
            x: sel.x,
            z: sel.z,
            faction: sel.faction,
          });
        }

        // Paper Fold & Wrap: holding while moving back lets Paper take a short evasive step
        if (
          sel.faction === 'paper' &&
          canAct &&
          sel.paperEvadeTimer <= 0 &&
          sel.paperEvadeCooldown <= 0 &&
          moveMag > 0.25
        ) {
          const threat = this.findNearestRival(sel);
          if (threat) {
            const toThreatX = threat.x - sel.x;
            const toThreatZ = threat.z - sel.z;
            const dThreat = Math.hypot(toThreatX, toThreatZ) || 1;
            const moveDirX = input.moveX / moveMag;
            const moveDirZ = input.moveZ / moveMag;
            const dotTowardThreat =
              (toThreatX / dThreat) * moveDirX + (toThreatZ / dThreat) * moveDirZ;

            // Moving backward (away from rival / ball) triggers Paper's short evasive backstep!
            if (dotTowardThreat < -0.25 && dThreat < 14) {
              sel.paperEvadeTimer = TUNING.PAPER_EVADE_DURATION;
              sel.paperEvadeCooldown = TUNING.PAPER_EVADE_COOLDOWN;
              sel.paperEvadeDirX = moveDirX;
              sel.paperEvadeDirZ = moveDirZ;
              sel.paperBaitTimer = TUNING.PAPER_BAIT_MEMORY_SEC;
              // Face toward the threat while folding back so player sees the incoming whiff!
              sel.facingX = toThreatX / dThreat;
              sel.facingZ = toThreatZ / dThreat;
            }
          }
        }
      }

      if (action2JustReleased && m.holdStartedWithoutBall) {
        const heldTime = m.holdDuration;
        sel.chargingHoldSec = 0;
        sel.chargeReady = false;
        m.holdDuration = 0;
        m.holdStartedWithoutBall = false;

        if (canAct) {
          if (heldTime >= TUNING.SIGNATURE_HOLD_MIN) {
            this.triggerSignatureMove(sel, m.aimX, m.aimZ);
          } else {
            this.triggerAthleteAction(sel, 'standard_clash', m.aimX, m.aimZ);
          }
        }
      }
    }

    m.prevAction2Down = input.action2Down;
  }

  public triggerSignatureMove(athlete: AthleteState, aimX: number, aimZ: number): void {
    const len = Math.hypot(aimX, aimZ) || 1;
    const dirX = aimX / len;
    const dirZ = aimZ / len;

    if (athlete.faction === 'rock') {
      this.triggerAthleteAction(athlete, 'sig_rock', dirX, dirZ);
    } else if (athlete.faction === 'paper') {
      this.triggerAthleteAction(athlete, 'sig_paper', dirX, dirZ);
    } else {
      // Scissors — Cross-Cut: short diagonal burst in player's chosen sideways aim!
      this.triggerAthleteAction(athlete, 'sig_scissors', dirX, dirZ);
    }
  }

  public triggerAthleteAction(
    athlete: AthleteState,
    type: ActionType,
    dirX: number,
    dirZ: number,
  ): void {
    const len = Math.hypot(dirX, dirZ) || 1;
    const nx = dirX / len;
    const nz = dirZ / len;

    athlete.actionType = type;
    athlete.actionPhase = 'windup';
    athlete.actionTimer = 0;
    athlete.actionDirX = nx;
    athlete.actionDirZ = nz;
    athlete.facingX = nx;
    athlete.facingZ = nz;
    athlete.actionCommittedHit = false;
    athlete.actionId = this.actionSeq++;
    athlete.chargingHoldSec = 0;
    athlete.chargeReady = false;

    if (type === 'poke') {
      this.emitEvent({ kind: 'poke', x: athlete.x, z: athlete.z, faction: athlete.faction });
    } else if (type === 'sig_rock' || type === 'sig_paper' || type === 'sig_scissors') {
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

    // Find best open outfielder teammate within aim cone for crisp arcade passing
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

      // Favor well-aligned teammates slightly ahead of carrier, de-prioritize GK slightly
      const gkPenalty = mate.role === 'gk' ? -0.25 : 0;
      const score = dot * 2.2 - dist * 0.025 + gkPenalty;
      if (score > bestScore) {
        bestScore = score;
        targetMate = mate;
      }
    }

    if (targetMate) {
      // Lead the pass gently using teammate velocity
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
    this.ball.x = carrier.x + dirX * (TUNING.BALL_DRIBBLE_OFFSET + 0.35);
    this.ball.z = carrier.z + dirZ * (TUNING.BALL_DRIBBLE_OFFSET + 0.35);
    this.ball.y = TUNING.BALL_RADIUS;
    this.ball.vx = dirX * TUNING.PASS_SPEED;
    this.ball.vz = dirZ * TUNING.PASS_SPEED;
    this.ball.vy = 0.8;
    carrier.stealCooldown = TUNING.BALL_STEAL_COOLDOWN;
    carrier.facingX = dirX;
    carrier.facingZ = dirZ;

    // Passing ends restart protection immediately!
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

    // Soft aim assist toward rival goal ONLY if player is already aiming closely at it,
    // leaving full freedom to aim at walls for intentional bank shots!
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
      // Blend 45% toward goal center while keeping player's corner aim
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
    this.ball.x = carrier.x + dirX * (TUNING.BALL_DRIBBLE_OFFSET + 0.45);
    this.ball.z = carrier.z + dirZ * (TUNING.BALL_DRIBBLE_OFFSET + 0.45);
    this.ball.y = TUNING.BALL_RADIUS + 0.15;
    this.ball.vx = dirX * TUNING.SHOT_SPEED;
    this.ball.vz = dirZ * TUNING.SHOT_SPEED;
    this.ball.vy = TUNING.SHOT_LIFT_VY;
    carrier.stealCooldown = TUNING.BALL_STEAL_COOLDOWN * 1.4;
    carrier.facingX = dirX;
    carrier.facingZ = dirZ;

    // Shooting ends restart protection immediately!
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
      case 'sig_scissors':
        return {
          windup: TUNING.SCISSORS_WINDUP,
          active: TUNING.SCISSORS_ACTIVE,
          recovery: TUNING.SCISSORS_RECOVERY,
        };
      case 'sig_rock':
        return {
          windup: TUNING.ROCK_WINDUP,
          active: TUNING.ROCK_ACTIVE,
          recovery: TUNING.ROCK_RECOVERY,
        };
      case 'sig_paper':
        return {
          windup: TUNING.PAPER_WINDUP,
          active: TUNING.PAPER_ACTIVE,
          recovery: TUNING.PAPER_RECOVERY,
        };
      default:
        return { windup: 0, active: 0, recovery: 0 };
    }
  }

  private advanceAthleteActionAndStatus(a: AthleteState, dt: number): boolean {
    if (a.stealCooldown > 0) a.stealCooldown = Math.max(0, a.stealCooldown - dt);
    if (a.paperEvadeCooldown > 0) a.paperEvadeCooldown = Math.max(0, a.paperEvadeCooldown - dt);
    if (a.paperBaitTimer > 0) a.paperBaitTimer = Math.max(0, a.paperBaitTimer - dt);
    if (a.baitedExpireTimer > 0) {
      a.baitedExpireTimer = Math.max(0, a.baitedExpireTimer - dt);
      if (a.baitedExpireTimer === 0) a.baitedByPaperId = null;
    }

    // Knockdown state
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

    // Trade stagger state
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

    // Paper evasive backstep while holding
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

    // Committed action state machine (cannot be cancelled by switching or mashing!)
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
        // Apply committed action kinematics
        if (a.actionType === 'poke') {
          a.vx = a.actionDirX * TUNING.POKE_LUNGE_SPEED;
          a.vz = a.actionDirZ * TUNING.POKE_LUNGE_SPEED;
        } else if (a.actionType === 'standard_clash') {
          a.vx = a.actionDirX * TUNING.STANDARD_LUNGE_SPEED;
          a.vz = a.actionDirZ * TUNING.STANDARD_LUNGE_SPEED;
        } else if (a.actionType === 'sig_scissors') {
          a.vx = a.actionDirX * TUNING.SCISSORS_BURST_SPEED;
          a.vz = a.actionDirZ * TUNING.SCISSORS_BURST_SPEED;
        } else if (a.actionType === 'sig_rock') {
          // Rock plants firmly on release!
          a.vx *= Math.exp(-18 * dt);
          a.vz *= Math.exp(-18 * dt);
        } else if (a.actionType === 'sig_paper') {
          a.vx = a.actionDirX * TUNING.PAPER_WRAP_LUNGE_SPEED;
          a.vz = a.actionDirZ * TUNING.PAPER_WRAP_LUNGE_SPEED;
        }

        if (a.actionTimer >= dur.active) {
          a.actionPhase = 'recovery';
          a.actionTimer = 0;
          if (!a.actionCommittedHit && a.actionType !== 'poke' && a.actionType !== 'sig_rock') {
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
        // Decelerate into vulnerable recovery stance
        a.vx *= Math.exp(-8.5 * dt);
        a.vz *= Math.exp(-8.5 * dt);
        if (a.actionTimer >= dur.recovery) {
          a.actionType = 'none';
          a.actionPhase = 'none';
          a.actionTimer = 0;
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
    // Slight slow while charging signature so holding doesn't give free sprint
    if (a.chargingHoldSec > 0) {
      maxSpeed *= 0.84;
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

    // Smooth facing toward aim direction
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

    // If GK holds ball, quickly distribute to an open outfield teammate!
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

    // Track ball angle along the goal mouth chord
    const toBallX = this.ball.x - edge.midX;
    const toBallZ = this.ball.z - edge.midZ;
    const lateralProj = toBallX * edge.tangentX + toBallZ * edge.tangentZ;
    const clampedLat = Math.max(
      -TUNING.GOAL_HALF_WIDTH + 1.4,
      Math.min(TUNING.GOAL_HALF_WIDTH - 1.4, lateralProj * 0.65),
    );
    const distBallToGoal = Math.hypot(toBallX, toBallZ);

    // Step slightly out to narrow angles when ball is close
    const standOff = distBallToGoal < 14 ? 3.2 : 2.1;
    let targetX = edge.midX + inX * standOff + edge.tangentX * clampedLat;
    let targetZ = edge.midZ + inZ * standOff + edge.tangentZ * clampedLat;

    // Rush loose ball inside crease
    if (!this.ball.carrierId && distBallToGoal < TUNING.GOAL_CREASE_RADIUS * 0.9) {
      targetX = this.ball.x;
      targetZ = this.ball.z;
    }

    // Intercept fast incoming shot toward this goal
    const ballSpeedTowardGoal = this.ball.vx * edge.outNormalX + this.ball.vz * edge.outNormalZ;
    const gkSpeed = ballSpeedTowardGoal > 10 && distBallToGoal < 24 ? TUNING.AI_GK_DIVE_SPEED : TUNING.GK_SPEED;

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

    // Face the ball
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

    // If this teammate is the designated pass receiver, run sharply to meet the ball!
    if (this.ball.passTargetId === a.id && !this.ball.carrierId) {
      targetX = this.ball.x + this.ball.vx * 0.22;
      targetZ = this.ball.z + this.ball.vz * 0.22;
    } else if (myTeamHasBall && carrier) {
      // Offer passing lanes & make attacking runs toward BOTH rival goals!
      const bestRivalGoal = this.pickBestAttackGoal(a.faction, carrier.x, carrier.z);
      const goalPos = getGoalCenter(bestRivalGoal);

      if (a.role === 'fwd') {
        // Push forward into open scoring lane near rival goal
        const lateralSpread = (a.squadIndex - 9) * 7.2;
        const gx = goalPos.x - a.homeX;
        const gz = goalPos.z - a.homeZ;
        const gLen = Math.hypot(gx, gz) || 1;
        const perpX = -gz / gLen;
        const perpZ = gx / gLen;
        targetX = a.homeX * 0.35 + goalPos.x * 0.55 + perpX * lateralSpread;
        targetZ = a.homeZ * 0.35 + goalPos.z * 0.55 + perpZ * lateralSpread;
      } else if (a.role === 'mid') {
        // Support carrier at passing triangles
        targetX = a.homeX * 0.55 + this.ball.x * 0.35 + goalPos.x * 0.1;
        targetZ = a.homeZ * 0.55 + this.ball.z * 0.35 + goalPos.z * 0.1;
      } else {
        // Defenders shift conservatively with ball while guarding home goal
        targetX = a.homeX * 0.72 + this.ball.x * 0.28;
        targetZ = a.homeZ * 0.72 + this.ball.z * 0.28;
      }

      // Keep clear spacing from carrier so passing lane stays open
      const dCarrier = Math.hypot(targetX - carrier.x, targetZ - carrier.z);
      if (dCarrier < 7.5 && dCarrier > 0.1) {
        targetX += ((targetX - carrier.x) / dCarrier) * (7.5 - dCarrier);
        targetZ += ((targetZ - carrier.z) / dCarrier) * (7.5 - dCarrier);
      }
    } else {
      // Defending / contesting loose ball
      const distBallToMyGoal = Math.hypot(this.ball.x - myGoal.x, this.ball.z - myGoal.z);
      if (a.role === 'def') {
        // Track between ball and own goal
        const weight = distBallToMyGoal < 24 ? 0.45 : 0.25;
        targetX = a.homeX * (1 - weight) + this.ball.x * weight;
        targetZ = a.homeZ * (1 - weight) + this.ball.z * weight;
      } else if (a.role === 'mid') {
        targetX = a.homeX * 0.52 + this.ball.x * 0.48;
        targetZ = a.homeZ * 0.52 + this.ball.z * 0.48;
      } else {
        // Forwards hover ready for counterattack, or chase if closest
        targetX = a.homeX * 0.65 + this.ball.x * 0.35;
        targetZ = a.homeZ * 0.65 + this.ball.z * 0.35;
      }
    }

    // Clamp target inside pitch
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
      // Count rival defenders blocking the lane to this goal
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
   * AI Manager brain for non-human factions.
   * Finds passing lanes, attacks whichever rival goal has the best opening,
   * uses signature moves occasionally, and reacts with a realistic delay so
   * human players can genuinely bait and outplay them!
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

    // Auto-switch AI manager to closest outfielder to ball periodically when off-ball
    if (!hasBall && m.aiReactionTimer <= 0) {
      const closest = this.findBestOutfielderForBall(faction, null);
      if (closest && closest.id !== sel.id) {
        const dSel = Math.hypot(sel.x - this.ball.x, sel.z - this.ball.z);
        const dClosest = Math.hypot(closest.x - this.ball.x, closest.z - this.ball.z);
        if (dClosest + 2.5 < dSel) {
          m.selectedAthleteId = closest.id;
          m.aiReactionTimer = TUNING.AI_REACTION_DELAY_MIN;
        }
      }
    }

    const active = this.athletesById.get(m.selectedAthleteId) ?? sel;

    if (this.ball.carrierId === active.id) {
      // ATTACKING WITH BALL
      const targetGoalFaction = this.pickBestAttackGoal(faction, active.x, active.z);
      const goal = getGoalCenter(targetGoalFaction);
      const dx = goal.x - active.x;
      const dz = goal.z - active.z;
      const distGoal = Math.hypot(dx, dz) || 1;
      const gx = dx / distGoal;
      const gz = dz / distGoal;

      inp.moveX = gx;
      inp.moveZ = gz;

      const rival = this.findNearestRival(active);
      const distRival = rival ? Math.hypot(rival.x - active.x, rival.z - active.z) : 99;

      // Shoot when within range and clear angle
      if (distGoal < TUNING.AI_SHOOT_RANGE && distRival > 3.2) {
        inp.action2Down = true;
        return inp;
      }

      // Pass if pressured or teammate has a great attacking lane
      if (m.aiPassTimer <= 0 && (distRival < 6.5 || this.rand() < 0.06)) {
        const mate = this.findOpenTeammate(active);
        if (mate) {
          const mx = mate.x - active.x;
          const mz = mate.z - active.z;
          const md = Math.hypot(mx, mz) || 1;
          inp.moveX = mx / md;
          inp.moveZ = mz / md;
          inp.action1Pressed = true;
          m.aiPassTimer = TUNING.AI_PASS_DECISION_INTERVAL + this.rand() * 0.4;
          return inp;
        }
      }

      // Evade close defender laterally while carrying
      if (rival && distRival < 6.5) {
        const rx = rival.x - active.x;
        const rz = rival.z - active.z;
        const sideSign = rx * gz - rz * gx >= 0 ? -1 : 1;
        inp.moveX = gx * 0.72 + -gz * sideSign * 0.68;
        inp.moveZ = gz * 0.72 + gx * sideSign * 0.68;
      }

      return inp;
    }

    // DEFENDING / CONTESTING BALL
    const carrier = this.ball.carrierId ? this.athletesById.get(this.ball.carrierId) ?? null : null;
    const tx = carrier ? carrier.x : this.ball.x + this.ball.vx * 0.15;
    const tz = carrier ? carrier.z : this.ball.z + this.ball.vz * 0.15;
    const dx = tx - active.x;
    const dz = tz - active.z;
    const dist = Math.hypot(dx, dz) || 1;

    inp.moveX = dx / dist;
    inp.moveZ = dz / dist;

    // If charging a signature move, finish releasing cleanly once ready!
    if (m.holdStartedWithoutBall && m.prevAction2Down) {
      if (m.holdDuration >= TUNING.SIGNATURE_HOLD_MIN + 0.06) {
        // Aim sideways for Scissors Cross-Cut, forward for Rock/Paper
        if (faction === 'scissors') {
          const perpX = -dz / dist;
          const perpZ = dx / dist;
          inp.moveX = (dx / dist) * 0.62 + perpX * 0.78;
          inp.moveZ = (dz / dist) * 0.62 + perpZ * 0.78;
        }
        inp.action2Down = false; // release triggers signature!
        m.aiSignatureCooldown = TUNING.AI_SIGNATURE_COOLDOWN + this.rand() * 1.5;
      } else {
        inp.action2Down = true;
        if (faction === 'paper') {
          // Paper backs away while holding to evade
          inp.moveX = -dx / dist;
          inp.moveZ = -dz / dist;
        }
      }
      return inp;
    }

    // React with realistic human-like delay to nearby rival / carrier
    if (carrier && carrier.faction !== faction && dist < 8.0) {
      if (m.aiPendingClashDelay < 0) {
        // Queue a visible reaction delay so human players can bait AI!
        m.aiPendingClashDelay =
          TUNING.AI_REACTION_DELAY_MIN +
          this.rand() * (TUNING.AI_REACTION_DELAY_MAX - TUNING.AI_REACTION_DELAY_MIN);
      } else {
        m.aiPendingClashDelay -= dt;
        if (m.aiPendingClashDelay <= 0) {
          m.aiPendingClashDelay = -1;
          if (dist < TUNING.POKE_REACH + 0.8 && this.rand() < 0.42) {
            inp.action1Pressed = true; // Poke steal
          } else if (dist < 6.2 && m.aiSignatureCooldown <= 0 && this.rand() < 0.35) {
            inp.action2Down = true; // Begin signature hold
          } else if (dist < 4.6) {
            // Tap Standard Clash (press this frame, release next frame)
            inp.action2Down = true;
            m.aiSignatureCooldown = Math.max(m.aiSignatureCooldown, 0.45);
          }
        }
      }
    } else {
      m.aiPendingClashDelay = -1;
      // Release short tap clash on next tick
      if (m.prevAction2Down && !m.holdStartedWithoutBall) {
        inp.action2Down = false;
      }
    }

    // Also release a standard clash tap cleanly after 1 tick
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
   * Tracks when a rival commits a clash near a Paper athlete and misses —
   * marking that rival as baited so Paper's Fold & Wrap can punish during recovery!
   */
  private updatePaperBaitTracking(_dt: number): void {
    for (const paper of this.athletes) {
      if (paper.faction !== 'paper' || paper.benchedTimer > 0 || paper.knockdownTimer > 0) {
        continue;
      }

      const paperEvadingOrBaiting =
        paper.paperEvadeTimer > 0 || paper.paperBaitTimer > 0 || paper.chargingHoldSec > 0;
      if (!paperEvadingOrBaiting) continue;

      for (const rival of this.athletes) {
        if (rival.faction === 'paper' || rival.benchedTimer > 0) continue;
        if (
          rival.actionType === 'standard_clash' ||
          rival.actionType === 'sig_scissors' ||
          rival.actionType === 'sig_rock'
        ) {
          if (rival.actionPhase === 'recovery' && !rival.actionCommittedHit) {
            const dist = Math.hypot(rival.x - paper.x, rival.z - paper.z);
            if (dist <= TUNING.PAPER_BAIT_DETECT_RADIUS) {
              rival.baitedByPaperId = paper.id;
              rival.baitedExpireTimer = TUNING.PAPER_BAIT_MEMORY_SEC;
            }
          }
        }
      }
    }
  }

  /**
   * Any faction can steal an exposed ball with a well-timed Poke (J without possession).
   */
  private resolvePokes(): void {
    for (const a of this.athletes) {
      if (a.benchedTimer > 0 || a.actionType !== 'poke' || a.actionPhase !== 'active') continue;
      if (a.actionCommittedHit) continue;

      // Respect restart protection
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

      // Clean poke steal!
      a.actionCommittedHit = true;
      if (prevCarrier) {
        prevCarrier.stealCooldown = TUNING.BALL_STEAL_COOLDOWN * 2.2;
      }
      this.ball.carrierId = null;
      this.ball.passTargetId = null;
      this.ball.passLockTimer = 0;
      this.ball.lastTouchFaction = a.faction;
      this.ball.lastTouchAthleteId = a.id;
      this.ball.vx = a.actionDirX * TUNING.POKE_BALL_IMPULSE;
      this.ball.vz = a.actionDirZ * TUNING.POKE_BALL_IMPULSE;
      this.ball.vy = 1.6;
    }
  }

  private updateBallPhysics(dt: number, allowScoringAndPickup: boolean): void {
    if (this.ball.passLockTimer > 0) {
      this.ball.passLockTimer = Math.max(0, this.ball.passLockTimer - dt);
      if (this.ball.passLockTimer === 0) this.ball.passTargetId = null;
    }

    const carrier = this.ball.carrierId ? this.athletesById.get(this.ball.carrierId) ?? null : null;
    if (carrier) {
      if (carrier.benchedTimer > 0 || carrier.knockdownTimer > 0) {
        this.ball.carrierId = null;
      } else {
        // Smooth dribble position right in front of carrier
        this.ball.x = carrier.x + carrier.facingX * TUNING.BALL_DRIBBLE_OFFSET;
        this.ball.z = carrier.z + carrier.facingZ * TUNING.BALL_DRIBBLE_OFFSET;
        this.ball.y = TUNING.BALL_RADIUS;
        this.ball.vx = carrier.vx;
        this.ball.vz = carrier.vz;
        this.ball.vy = 0;
        this.ball.lastTouchFaction = carrier.faction;
        this.ball.lastTouchAthleteId = carrier.id;
        return;
      }
    }

    // Free-flight ball physics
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
      // Ground rolling friction
      const drag = Math.exp(-TUNING.BALL_GROUND_FRICTION * dt);
      this.ball.vx *= drag;
      this.ball.vz *= drag;
    } else {
      // Light air drag
      const airDrag = Math.exp(-0.35 * dt);
      this.ball.vx *= airDrag;
      this.ball.vz *= airDrag;
    }

    // Hex wall bounce & goal scoring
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

    // Loose ball pickup by closest eligible athlete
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
        // Don't pick up mid-clash windup/active
        if (a.actionPhase === 'windup' || a.actionPhase === 'active') continue;

        const r = a.role === 'gk' ? TUNING.BALL_PICKUP_RADIUS + 0.45 : TUNING.BALL_PICKUP_RADIUS;
        const d = Math.hypot(a.x - this.ball.x, a.z - this.ball.z);
        if (d <= r && d < bestDist) {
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

        // Auto-switch manager to outfielder who received their completed pass (or picked up ball)
        if (bestPicker.role !== 'gk') {
          const mgr = this.managers[bestPicker.faction];
          if (wasPassToMe || mgr.selectedAthleteId !== bestPicker.id) {
            const oldSel = this.athletesById.get(mgr.selectedAthleteId);
            if (oldSel) {
              oldSel.chargingHoldSec = 0;
              oldSel.chargeReady = false;
            }
            mgr.selectedAthleteId = bestPicker.id;
            mgr.holdDuration = 0;
            mgr.holdStartedWithoutBall = false;
          }
        }
      }
    }
  }

  private handleGoalScored(concedingFaction: FactionId): void {
    // Credit the rival team that last touched the ball (or nearest rival if own-goal)
    let scorer: FactionId;
    if (this.ball.lastTouchFaction && this.ball.lastTouchFaction !== concedingFaction) {
      scorer = this.ball.lastTouchFaction;
    } else {
      // Fallback: nearest rival athlete to the ball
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

    // Reset outfielders smoothly toward formations (keeping active bench timers intact!)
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
      a.chargingHoldSec = 0;
      a.chargeReady = false;
      a.baitedByPaperId = null;

      // Push rival players outside the conceding team's protected restart circle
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

    // Place ball with an available midfielder/forward of the conceding faction at the restart anchor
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
      this.ball.y = TUNING.BALL_RADIUS;
      this.ball.vx = 0;
      this.ball.vy = 0;
      this.ball.vz = 0;
      this.ball.lastTouchFaction = concedingFaction;
      this.ball.lastTouchAthleteId = starter.id;
      this.managers[concedingFaction].selectedAthleteId = starter.id;
    } else {
      this.ball.carrierId = null;
      this.ball.x = anchor.x;
      this.ball.z = anchor.z;
      this.ball.y = TUNING.BALL_RADIUS;
      this.ball.vx = 0;
      this.ball.vy = 0;
      this.ball.vz = 0;
    }
  }
}
