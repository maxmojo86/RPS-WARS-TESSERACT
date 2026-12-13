import { getGoalCenter, getGoalEdge, HEX_EDGES } from '../game/hexPitch';
import {
  FACTIONS,
  FACTION_META,
  MATCHUP_SKILLS,
  TUNING,
  type FactionId,
  type MatchupSkillType,
} from '../game/tuning';
import type { GameEvent, MatchSnapshot } from '../game/types';
import {
  buildCommentatorTimingPlan,
  DEFAULT_COMMENTATOR_MANIFEST,
  type CommentatorsManifest,
  type CommentatorTimingPlan,
} from './commentatorManifest';

export type CommentatorTriggerKind =
  | 'kickoff_welcome'
  | 'clean_goal'
  | 'big_miss'
  | 'interception'
  | 'tactical_reversal'
  | 'third_team_turnover'
  | 'late_lead_change'
  | 'spectacular_finish'
  | 'dramatic_reversal';

export interface ActiveCommentatorCue {
  id: string;
  eventKey: string;
  faction: FactionId;
  name: string;
  role: string;
  trigger: CommentatorTriggerKind;
  caption: string;
  priority: 'welcome' | 'high' | 'ordinary';
  startedAtMs: number;
  plan: CommentatorTimingPlan;
  usesExistingWelcomeAudio: boolean;
}

interface PendingCommentatorCandidate {
  id: string;
  eventKey: string;
  faction: FactionId;
  trigger: CommentatorTriggerKind;
  caption: string;
  reactionClip: 'reaction_a' | 'reaction_b' | null;
  priority: 'welcome' | 'high' | 'ordinary';
  createdAtMs: number;
  earliestShowAtMs: number;
  expiresAtMs: number;
  usesExistingWelcomeAudio: boolean;
}

interface RecentPass {
  faction: FactionId;
  atMs: number;
  eventId: number;
}

interface RecentShot {
  faction: FactionId;
  x: number;
  z: number;
  atMs: number;
  eventId: number;
  wasQuickAfterPass: boolean;
}

interface RecentWallBank {
  edge: number;
  x: number;
  z: number;
  atMs: number;
  eventId: number;
}

interface RecentClash {
  factionA: FactionId;
  factionB: FactionId;
  atMs: number;
  eventId: number;
  claimedThirdTeamTurnover: boolean;
}

export const ORDINARY_MIN_GAP_MS = 18_000;
export const ORDINARY_MATCH_CAP = 4;
export const STALE_REACTION_MAX_AGE_MS = 1_800;
export const MISS_CONFIRM_DELAY_MS = 450;
export const LATE_GAME_THRESHOLD_SEC = 45;

function factionName(f: FactionId): string {
  return FACTION_META[f].name;
}

function formatScoreSummary(scores: Record<FactionId, number>): string {
  return `R ${scores.rock} · P ${scores.paper} · S ${scores.scissors}`;
}

function getLeaderState(scores: Record<FactionId, number>): {
  maxScore: number;
  leaders: FactionId[];
  soleLeader: FactionId | null;
} {
  const maxScore = Math.max(scores.rock, scores.paper, scores.scissors);
  const leaders = FACTIONS.filter((f) => scores[f] === maxScore);
  return {
    maxScore,
    leaders,
    soleLeader: leaders.length === 1 ? leaders[0] : null,
  };
}

function skillDisplayName(actionType?: string): string | null {
  if (!actionType) return null;
  if (actionType in MATCHUP_SKILLS) {
    return MATCHUP_SKILLS[actionType as MatchupSkillType].name;
  }
  return null;
}

function thirdFaction(a: FactionId, b: FactionId): FactionId {
  return FACTIONS.find((f) => f !== a && f !== b) ?? 'rock';
}

/**
 * Client-only presentation director for the 2D claymation commentators.
 *
 * Strictly independent of MatchEngine: consumes snapshots and existing GameEvents,
 * enforces 18s minimum gap & 4 ordinary pop-up cap (in addition to Vance's welcome),
 * prioritizes late lead changes over queued ordinary lines, drops stale reactions,
 * deduplicates repeated online snapshots by match session + event ID, and resets
 * cleanly on rematch or leaving a room.
 */
export class CommentaryDirector {
  private manifest: CommentatorsManifest;
  private enabled = true;
  private sessionKey = 'init:0';
  private sessionGen = 0;

  private activeCue: ActiveCommentatorCue | null = null;
  private pendingCue: PendingCommentatorCandidate | null = null;
  private cueSeq = 1;

  // Pacing & caps
  private ordinaryShownCount = 0;
  private lastOrdinaryEndMs = -Infinity;
  private highPriorityUsedCount = 0;
  private lastTriggerShownMs = new Map<CommentatorTriggerKind, number>();

  // Deduplication & rematch detection for online play
  private seenEventKeys = new Set<string>();
  private welcomeShownForSession = false;
  private lastSeenTick = -1;
  private lastSeenClockSec: number = TUNING.MATCH_DURATION_SEC;

  // Short-lived rolling context for unambiguous event sequences
  private lastPass: RecentPass | null = null;
  private lastShot: RecentShot | null = null;
  private lastWallBank: RecentWallBank | null = null;
  private lastClash: RecentClash | null = null;
  private prevCarrierFaction: FactionId | null = null;
  private prevBallWasGroundPass = false;
  private prevBallPassOrigin: FactionId | null = null;
  private variantCounter = 0;

  constructor(manifest: CommentatorsManifest = DEFAULT_COMMENTATOR_MANIFEST) {
    this.manifest = manifest;
  }

  public setManifest(manifest: CommentatorsManifest): void {
    this.manifest = manifest;
  }

  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) {
      this.activeCue = null;
      this.pendingCue = null;
    }
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  public reset(reasonKey = 'match'): void {
    this.sessionGen += 1;
    this.sessionKey = `${reasonKey}:${this.sessionGen}`;
    this.activeCue = null;
    this.pendingCue = null;
    this.ordinaryShownCount = 0;
    this.lastOrdinaryEndMs = -Infinity;
    this.highPriorityUsedCount = 0;
    this.lastTriggerShownMs.clear();
    this.seenEventKeys.clear();
    this.welcomeShownForSession = false;
    this.lastSeenTick = -1;
    this.lastSeenClockSec = TUNING.MATCH_DURATION_SEC;
    this.lastPass = null;
    this.lastShot = null;
    this.lastWallBank = null;
    this.lastClash = null;
    this.prevCarrierFaction = null;
    this.prevBallWasGroundPass = false;
    this.prevBallPassOrigin = null;
  }

  public getActiveCue(): ActiveCommentatorCue | null {
    return this.activeCue;
  }

  public getStats(): {
    ordinaryShownCount: number;
    highPriorityUsedCount: number;
    welcomeShown: boolean;
    sessionKey: string;
  } {
    return {
      ordinaryShownCount: this.ordinaryShownCount,
      highPriorityUsedCount: this.highPriorityUsedCount,
      welcomeShown: this.welcomeShownForSession,
      sessionKey: this.sessionKey,
    };
  }

  /**
   * Optional hook when Web Speech finishes early or takes slightly longer for
   * Vance's kickoff welcome; transitions Vance cleanly into his idle settle.
   */
  public notifyWelcomeSpeechEnded(nowMs: number): void {
    if (!this.activeCue || this.activeCue.trigger !== 'kickoff_welcome') return;
    const elapsed = Math.max(0, nowMs - this.activeCue.startedAtMs);
    const minTalk = Math.max(900, elapsed - this.activeCue.plan.reactionDurationMs);
    this.activeCue = {
      ...this.activeCue,
      plan: buildCommentatorTimingPlan(
        this.activeCue.plan.reactionClip,
        this.activeCue.caption,
        this.manifest,
        minTalk,
      ),
    };
  }

  /**
   * Advance director clock: expires finished active pop-ups, drops stale
   * pending reactions, and promotes a ready pending candidate if slot is free.
   */
  public tick(nowMs: number): ActiveCommentatorCue | null {
    if (!this.enabled) {
      this.activeCue = null;
      this.pendingCue = null;
      return null;
    }

    if (this.activeCue) {
      const elapsed = nowMs - this.activeCue.startedAtMs;
      if (elapsed >= this.activeCue.plan.totalDurationMs) {
        if (this.activeCue.priority === 'ordinary') {
          this.lastOrdinaryEndMs = this.activeCue.startedAtMs + this.activeCue.plan.totalDurationMs;
        }
        this.activeCue = null;
      }
    }

    // Drop stale pending reactions instead of stacking them
    if (this.pendingCue && nowMs > this.pendingCue.expiresAtMs) {
      this.pendingCue = null;
    }

    // Promote pending candidate if slot is open and delay window passed
    if (!this.activeCue && this.pendingCue && nowMs >= this.pendingCue.earliestShowAtMs) {
      const cand = this.pendingCue;
      this.pendingCue = null;
      if (this.canShowPriority(cand.priority, nowMs)) {
        this.activateCandidate(cand, nowMs);
      }
    }

    return this.activeCue;
  }

  /**
   * Ingest a live MatchSnapshot and its events (local or online WebSocket).
   * Safe to call repeatedly with duplicate online snapshots: events are strictly
   * deduplicated by `${sessionKey}:${event.id}`.
   */
  public ingestSnapshot(
    snapshot: MatchSnapshot,
    events: GameEvent[],
    nowMs: number,
    matchNamespace = 'local',
  ): ActiveCommentatorCue | null {
    // Detect automatic rematch reset on online snapshots when tick resets downward
    if (
      this.lastSeenTick >= 0 &&
      (snapshot.tick < this.lastSeenTick - 5 ||
        (snapshot.tick === 0 && this.lastSeenTick > 0) ||
        snapshot.clockSec > this.lastSeenClockSec + 20)
    ) {
      this.reset(matchNamespace);
    }

    this.lastSeenTick = snapshot.tick;
    this.lastSeenClockSec = snapshot.clockSec;

    this.tick(nowMs);

    // Process each unseen event in order
    for (const ev of events) {
      const dedupeKey = `${this.sessionKey}:${ev.id}`;
      if (this.seenEventKeys.has(dedupeKey)) {
        continue;
      }
      this.seenEventKeys.add(dedupeKey);
      this.processEvent(ev, snapshot, nowMs, dedupeKey);
    }

    // Observe unambiguous ball-possession transitions (interceptions & 3rd-team turnovers)
    this.processPossessionTransitions(snapshot, nowMs);

    return this.tick(nowMs);
  }

  private processEvent(
    ev: GameEvent,
    snapshot: MatchSnapshot,
    nowMs: number,
    eventKey: string,
  ): void {
    // 1. Kickoff announcement -> Vance Sterling (using existing audio cue, never duplicated)
    if (ev.kind === 'announcement' && ev.label === 'Welcome to the Tesseract') {
      if (this.welcomeShownForSession) return;
      this.welcomeShownForSession = true;
      if (!this.enabled) return;

      const caption =
        this.manifest.commentators.rock.lines.intro || 'Welcome to the Tesseract.';
      this.activateCandidate(
        {
          id: `cue_${this.cueSeq++}`,
          eventKey,
          faction: 'rock',
          trigger: 'kickoff_welcome',
          caption,
          reactionClip: null,
          priority: 'welcome',
          createdAtMs: nowMs,
          earliestShowAtMs: nowMs,
          expiresAtMs: nowMs + STALE_REACTION_MAX_AGE_MS,
          usesExistingWelcomeAudio: true,
        },
        nowMs,
      );
      return;
    }

    // Track recent pass/shot/wall-bank/clash for unambiguous sequences
    if (ev.kind === 'pass' && ev.faction) {
      this.lastPass = { faction: ev.faction, atMs: nowMs, eventId: ev.id };
      return;
    }

    if (ev.kind === 'shot' && ev.faction) {
      const wasQuickAfterPass = Boolean(
        this.lastPass &&
          this.lastPass.faction === ev.faction &&
          nowMs - this.lastPass.atMs <= 1800,
      );
      this.lastShot = {
        faction: ev.faction,
        x: ev.x,
        z: ev.z,
        atMs: nowMs,
        eventId: ev.id,
        wasQuickAfterPass,
      };
      return;
    }

    if (ev.kind === 'wall_bank' && ev.wallEdge !== undefined) {
      this.lastWallBank = {
        edge: ev.wallEdge,
        x: ev.x,
        z: ev.z,
        atMs: nowMs,
        eventId: ev.id,
      };
      this.maybeScheduleBigMiss(ev, snapshot, nowMs, eventKey);
      return;
    }

    // Track meaningful contested clashes for unambiguous 3rd-team turnovers
    if (
      ev.kind === 'clash_trade' ||
      ev.kind === 'clash_pressure' ||
      ev.kind === 'clash_rps' ||
      ev.kind === 'clash_reversal'
    ) {
      const pair = this.identifyClashFactions(ev, snapshot);
      if (pair) {
        this.lastClash = {
          factionA: pair[0],
          factionB: pair[1],
          atMs: nowMs,
          eventId: ev.id,
          claimedThirdTeamTurnover: false,
        };
      }
    }

    if (!this.enabled) return;

    // 2. Goal -> Brix (Late lead change / Spectacular finish) or Vance (Clean goal)
    if (ev.kind === 'goal' && ev.faction && ev.loserFaction) {
      // Cancel any pending "big miss" if the ball actually banked in!
      if (this.pendingCue && this.pendingCue.trigger === 'big_miss') {
        this.pendingCue = null;
      }
      this.handleGoalEvent(ev, snapshot, nowMs, eventKey);
      return;
    }

    // 3. Explicit Cut the Lane interception -> Dr. Mara Chen
    if (ev.kind === 'clash_intercept' && ev.faction && ev.loserFaction) {
      this.handleInterceptionEvent(ev, snapshot, nowMs, eventKey);
      return;
    }

    // 4. Reversal -> Brix (dramatic reversal) or Dr. Mara Chen (tactical reversal)
    if (ev.kind === 'clash_reversal' && ev.faction && ev.loserFaction) {
      this.handleReversalEvent(ev, snapshot, nowMs, eventKey);
    }
  }

  private identifyClashFactions(
    ev: GameEvent,
    snapshot: MatchSnapshot,
  ): [FactionId, FactionId] | null {
    if (ev.faction && ev.loserFaction && ev.faction !== ev.loserFaction) {
      return [ev.faction, ev.loserFaction];
    }
    if (ev.kind === 'clash_trade') {
      const nearby = snapshot.athletes
        .filter(
          (a) =>
            a.benchedTimer <= 0 &&
            (a.staggerTimer > 0 || a.actionPhase === 'recovery') &&
            Math.hypot(a.x - ev.x, a.z - ev.z) <= 4.5,
        )
        .sort(
          (a, b) =>
            Math.hypot(a.x - ev.x, a.z - ev.z) - Math.hypot(b.x - ev.x, b.z - ev.z),
        );
      const unique: FactionId[] = [];
      for (const a of nearby) {
        if (!unique.includes(a.faction)) unique.push(a.faction);
        if (unique.length === 2) break;
      }
      if (unique.length === 2) {
        return [unique[0], unique[1]];
      }
    }
    return null;
  }

  private maybeScheduleBigMiss(
    wallEv: GameEvent,
    snapshot: MatchSnapshot,
    nowMs: number,
    eventKey: string,
  ): void {
    if (!this.enabled || !this.lastShot) return;
    if (nowMs - this.lastShot.atMs > 1250) return;

    const shooter = this.lastShot.faction;
    const edgeIdx = wallEv.wallEdge ?? -1;
    const edge = HEX_EDGES[edgeIdx];
    if (!edge) return;

    // Unambiguous miss: shot hit a rival goal's wall/post outside the mouth,
    // OR slammed wide off a rebound wall after being fired toward a rival half.
    const hitRivalGoalWall = edge.goalFaction !== null && edge.goalFaction !== shooter;
    const hitSideBoardWide = edge.goalFaction === null;
    if (!hitRivalGoalWall && !hitSideBoardWide) return;

    // Require shot to have been fired from realistic shooting range (not a deep own-box clearance)
    let closestRivalGoalDist = Infinity;
    for (const f of FACTIONS) {
      if (f === shooter) continue;
      const gc = getGoalCenter(f);
      const d = Math.hypot(this.lastShot.x - gc.x, this.lastShot.z - gc.z);
      if (d < closestRivalGoalDist) closestRivalGoalDist = d;
    }
    if (closestRivalGoalDist > 38) return;

    const shooterName = factionName(shooter);
    const scoreStr = formatScoreSummary(snapshot.scores);
    const lines = hitRivalGoalWall
      ? [
          `${shooterName} rattles the woodwork and misses. ${scoreStr}.`,
          `${shooterName} put that one into next week.`,
        ]
      : [
          `${shooterName} put that shot into next week.`,
          `Well wide of the target from ${shooterName}.`,
        ];
    const caption = lines[this.variantCounter++ % lines.length];

    // Consume shot so a double bounce doesn't re-queue
    this.lastShot = null;

    // Wait 450ms before displaying so an immediate bank-in goal cancels this miss
    this.considerCandidate(
      {
        id: `cue_${this.cueSeq++}`,
        eventKey,
        faction: 'rock',
        trigger: 'big_miss',
        caption,
        reactionClip: 'reaction_a',
        priority: 'ordinary',
        createdAtMs: nowMs,
        earliestShowAtMs: nowMs + MISS_CONFIRM_DELAY_MS,
        expiresAtMs: nowMs + STALE_REACTION_MAX_AGE_MS,
        usesExistingWelcomeAudio: false,
      },
      nowMs,
    );
  }

  private handleGoalEvent(
    ev: GameEvent,
    snapshot: MatchSnapshot,
    nowMs: number,
    eventKey: string,
  ): void {
    const scorer = ev.faction!;
    const conceder = ev.loserFaction!;
    const scorerName = factionName(scorer);
    const concederName = factionName(conceder);
    const scoreStr = formatScoreSummary(snapshot.scores);

    // Reconstruct pre-goal scores to check whether this goal changed the lead
    const prevScores: Record<FactionId, number> = {
      ...snapshot.scores,
      [scorer]: Math.max(0, snapshot.scores[scorer] - 1),
    };
    const prevLead = getLeaderState(prevScores);
    const nextLead = getLeaderState(snapshot.scores);
    const tookSoleLead =
      nextLead.soleLeader === scorer && prevLead.soleLeader !== scorer;
    const overtookSoleLeaderToTie =
      prevLead.soleLeader !== null &&
      prevLead.soleLeader !== scorer &&
      nextLead.leaders.includes(scorer);
    const isLeadChange = tookSoleLead || overtookSoleLeaderToTie;
    const isLateLeadChange =
      isLeadChange && snapshot.clockSec <= LATE_GAME_THRESHOLD_SEC;

    if (isLateLeadChange) {
      const caption = tookSoleLead
        ? `I was already packing up! ${scorerName} takes the lead late — ${scoreStr}!`
        : `LATE DRAMA! ${scorerName} levels it past ${concederName} — ${scoreStr}!`;
      this.considerCandidate(
        {
          id: `cue_${this.cueSeq++}`,
          eventKey,
          faction: 'scissors',
          trigger: 'late_lead_change',
          caption,
          reactionClip: 'reaction_b',
          priority: 'high',
          createdAtMs: nowMs,
          earliestShowAtMs: nowMs,
          expiresAtMs: nowMs + STALE_REACTION_MAX_AGE_MS,
          usesExistingWelcomeAudio: false,
        },
        nowMs,
      );
      this.lastShot = null;
      this.lastWallBank = null;
      return;
    }

    // Check if this goal was a confirmed spectacular finish (bank shot, tight angle, or long range)
    const wasBankShot = Boolean(this.lastWallBank && nowMs - this.lastWallBank.atMs <= 1400);
    let wasLongRange = false;
    let wasTightAngle = false;
    let wasQuickOneTouch = false;

    if (this.lastShot && this.lastShot.faction === scorer && nowMs - this.lastShot.atMs <= 2600) {
      const gc = getGoalCenter(conceder);
      const goalEdge = getGoalEdge(conceder);
      const dx = gc.x - this.lastShot.x;
      const dz = gc.z - this.lastShot.z;
      const dist = Math.hypot(dx, dz) || 1;
      const alignDot = Math.abs(
        (dx / dist) * goalEdge.outNormalX + (dz / dist) * goalEdge.outNormalZ,
      );
      wasLongRange = dist >= 19.5;
      wasTightAngle = alignDot < 0.62 && dist >= 7;
      wasQuickOneTouch = this.lastShot.wasQuickAfterPass;
    }

    this.lastShot = null;
    this.lastWallBank = null;

    if (wasBankShot || wasTightAngle || wasLongRange) {
      let caption: string;
      let reactionClip: 'reaction_a' | 'reaction_b' = 'reaction_b';
      if (wasBankShot) {
        caption = `OFF THE WALL! ${scorerName} banks it past ${concederName} — ${scoreStr}!`;
      } else if (wasTightAngle) {
        caption = `THAT gap?! ${scorerName} threads it past ${concederName} — ${scoreStr}!`;
        reactionClip = 'reaction_a';
      } else {
        caption = `FROM RANGE! ${scorerName} buries it on ${concederName} — ${scoreStr}!`;
      }

      this.considerCandidate(
        {
          id: `cue_${this.cueSeq++}`,
          eventKey,
          faction: 'scissors',
          trigger: 'spectacular_finish',
          caption,
          reactionClip,
          priority: 'ordinary',
          createdAtMs: nowMs,
          earliestShowAtMs: nowMs,
          expiresAtMs: nowMs + STALE_REACTION_MAX_AGE_MS,
          usesExistingWelcomeAudio: false,
        },
        nowMs,
      );
      return;
    }

    // Clean goal -> Vance Sterling (dry anchor)
    const scorerMargin =
      snapshot.scores[scorer] -
      Math.max(
        ...FACTIONS.filter((f) => f !== scorer).map((f) => snapshot.scores[f]),
      );
    const caption = wasQuickOneTouch
      ? `One touch. That’ll do. ${scorerName} past ${concederName} (${scoreStr}).`
      : this.variantCounter++ % 2 === 0
        ? `${scorerName} scores cleanly on ${concederName}. ${scoreStr}.`
        : `Tidy finish by ${scorerName} against ${concederName}. ${scoreStr}.`;

    this.considerCandidate(
      {
        id: `cue_${this.cueSeq++}`,
        eventKey,
        faction: 'rock',
        trigger: 'clean_goal',
        caption,
        reactionClip: scorerMargin >= 2 ? 'reaction_b' : 'reaction_a',
        priority: 'ordinary',
        createdAtMs: nowMs,
        earliestShowAtMs: nowMs,
        expiresAtMs: nowMs + STALE_REACTION_MAX_AGE_MS,
        usesExistingWelcomeAudio: false,
      },
      nowMs,
    );
  }

  private handleInterceptionEvent(
    ev: GameEvent,
    snapshot: MatchSnapshot,
    nowMs: number,
    eventKey: string,
  ): void {
    const winner = factionName(ev.faction!);
    const loser = factionName(ev.loserFaction!);
    const skill = skillDisplayName(ev.actionType);
    const scoreStr = formatScoreSummary(snapshot.scores);

    const caption = skill
      ? `${winner} read ${loser}’s pass early — clean ${skill}.`
      : `${winner} stepped across ${loser}’s passing lane. ${scoreStr}.`;

    this.considerCandidate(
      {
        id: `cue_${this.cueSeq++}`,
        eventKey,
        faction: 'paper',
        trigger: 'interception',
        caption,
        reactionClip: 'reaction_a',
        priority: 'ordinary',
        createdAtMs: nowMs,
        earliestShowAtMs: nowMs,
        expiresAtMs: nowMs + STALE_REACTION_MAX_AGE_MS,
        usesExistingWelcomeAudio: false,
      },
      nowMs,
    );
  }

  private handleReversalEvent(
    ev: GameEvent,
    snapshot: MatchSnapshot,
    nowMs: number,
    eventKey: string,
  ): void {
    const winnerId = ev.faction!;
    const loserId = ev.loserFaction!;
    const winner = factionName(winnerId);
    const loser = factionName(loserId);
    const skill = skillDisplayName(ev.actionType);
    const lead = getLeaderState(snapshot.scores);
    const loserIsLeading = lead.maxScore > 0 && lead.leaders.includes(loserId);

    const isScissorsCrossCutOnRock =
      ev.actionType === 'cross_cut' &&
      winnerId === 'scissors' &&
      loserId === 'rock';

    const isDramaticForBrix =
      isScissorsCrossCutOnRock ||
      (Boolean(ev.benched) && (snapshot.clockSec <= 60 || loserIsLeading));

    if (isDramaticForBrix) {
      let caption: string;
      if (isScissorsCrossCutOnRock) {
        caption = ev.benched
          ? 'OHH! Rock never saw the cut! Ten seconds on the bench!'
          : 'OHH! Rock never saw the cut!';
      } else if (skill && ev.benched) {
        caption = `OHH! ${winner} springs ${skill} on ${loser} — benched!`;
      } else if (skill) {
        caption = `OHH! Massive ${skill} reversal from ${winner} on ${loser}!`;
      } else {
        caption = `OHH! ${winner} turns the clash right back on ${loser}!`;
      }

      this.considerCandidate(
        {
          id: `cue_${this.cueSeq++}`,
          eventKey,
          faction: 'scissors',
          trigger: 'dramatic_reversal',
          caption,
          reactionClip: ev.benched ? 'reaction_b' : 'reaction_a',
          priority: 'ordinary',
          createdAtMs: nowMs,
          earliestShowAtMs: nowMs,
          expiresAtMs: nowMs + STALE_REACTION_MAX_AGE_MS,
          usesExistingWelcomeAudio: false,
        },
        nowMs,
      );
      return;
    }

    // Tactical reversal -> Dr. Mara Chen
    let caption: string;
    if (ev.actionType === 'brace') {
      caption = `${winner} timed that Brace cleanly — ${loser} ran straight into it.`;
    } else if (ev.actionType === 'fold_wrap') {
      caption = `Watch the footwork. ${winner}’s Fold & Wrap opened the gap on ${loser}.`;
    } else if (skill) {
      caption = `Watch the footwork. ${winner}’s ${skill} caught ${loser} committing early.`;
    } else {
      caption = `${winner} timed the reversal cleanly against ${loser}.`;
    }

    this.considerCandidate(
      {
        id: `cue_${this.cueSeq++}`,
        eventKey,
        faction: 'paper',
        trigger: 'tactical_reversal',
        caption,
        reactionClip: 'reaction_a',
        priority: 'ordinary',
        createdAtMs: nowMs,
        earliestShowAtMs: nowMs,
        expiresAtMs: nowMs + STALE_REACTION_MAX_AGE_MS,
        usesExistingWelcomeAudio: false,
      },
      nowMs,
    );
  }

  private processPossessionTransitions(snapshot: MatchSnapshot, nowMs: number): void {
    const carrier = snapshot.ball.carrierId
      ? snapshot.athletes.find((a) => a.id === snapshot.ball.carrierId) ?? null
      : null;
    const carrierFaction = carrier ? carrier.faction : null;

    if (this.enabled && carrierFaction && carrierFaction !== this.prevCarrierFaction) {
      // Unambiguous Sequence A: Third team collects the spill from a clash between the other two factions
      if (
        this.lastClash &&
        !this.lastClash.claimedThirdTeamTurnover &&
        nowMs - this.lastClash.atMs <= 2200 &&
        carrierFaction !== this.lastClash.factionA &&
        carrierFaction !== this.lastClash.factionB
      ) {
        this.lastClash.claimedThirdTeamTurnover = true;
        const third = thirdFaction(this.lastClash.factionA, this.lastClash.factionB);
        if (third === carrierFaction) {
          const eventKey = `${this.sessionKey}:turnover3:${this.lastClash.eventId}`;
          if (!this.seenEventKeys.has(eventKey)) {
            this.seenEventKeys.add(eventKey);
            const thirdName = factionName(third);
            const caption =
              this.variantCounter++ % 2 === 0
                ? `Both teams went for the ball. ${thirdName} went for the space.`
                : `${factionName(this.lastClash.factionA)} and ${factionName(this.lastClash.factionB)} clashed — ${thirdName} took the space.`;
            this.considerCandidate(
              {
                id: `cue_${this.cueSeq++}`,
                eventKey,
                faction: 'paper',
                trigger: 'third_team_turnover',
                caption,
                reactionClip: 'reaction_a',
                priority: 'ordinary',
                createdAtMs: nowMs,
                earliestShowAtMs: nowMs,
                expiresAtMs: nowMs + STALE_REACTION_MAX_AGE_MS,
                usesExistingWelcomeAudio: false,
              },
              nowMs,
            );
          }
        }
      }
      // Unambiguous Sequence B: Clean live ground-pass interception by a rival
      else if (
        this.prevBallWasGroundPass &&
        this.prevBallPassOrigin &&
        this.prevBallPassOrigin !== carrierFaction &&
        this.lastPass &&
        this.lastPass.faction === this.prevBallPassOrigin &&
        nowMs - this.lastPass.atMs <= 1100
      ) {
        const eventKey = `${this.sessionKey}:passint:${this.lastPass.eventId}`;
        if (!this.seenEventKeys.has(eventKey)) {
          this.seenEventKeys.add(eventKey);
          const interceptor = factionName(carrierFaction);
          const passer = factionName(this.prevBallPassOrigin);
          this.considerCandidate(
            {
              id: `cue_${this.cueSeq++}`,
              eventKey,
              faction: 'paper',
              trigger: 'interception',
              caption: `${interceptor} read ${passer}’s passing lane and stepped right in.`,
              reactionClip: 'reaction_a',
              priority: 'ordinary',
              createdAtMs: nowMs,
              earliestShowAtMs: nowMs,
              expiresAtMs: nowMs + STALE_REACTION_MAX_AGE_MS,
              usesExistingWelcomeAudio: false,
            },
            nowMs,
          );
        }
      }
    }

    this.prevCarrierFaction = carrierFaction;
    this.prevBallWasGroundPass = snapshot.ball.isGroundPass;
    this.prevBallPassOrigin = snapshot.ball.livePassOriginFaction;
  }

  private canShowPriority(
    priority: 'welcome' | 'high' | 'ordinary',
    nowMs: number,
    trigger?: CommentatorTriggerKind,
  ): boolean {
    if (priority === 'welcome') return true;
    if (priority === 'high') {
      // Late lead change takes priority over ordinary gap/queue (max 1 extra high-priority call if cap already hit)
      return this.highPriorityUsedCount < 1 || this.ordinaryShownCount < ORDINARY_MATCH_CAP;
    }
    if (this.ordinaryShownCount >= ORDINARY_MATCH_CAP) return false;
    if (nowMs - this.lastOrdinaryEndMs < ORDINARY_MIN_GAP_MS) return false;
    if (
      trigger &&
      (trigger === 'third_team_turnover' || trigger === 'big_miss')
    ) {
      const lastSame = this.lastTriggerShownMs.get(trigger) ?? -Infinity;
      if (nowMs - lastSame < 55_000) return false;
    }
    return true;
  }

  private considerCandidate(
    candidate: PendingCommentatorCandidate,
    nowMs: number,
  ): void {
    if (!this.enabled) return;

    // Late lead change always takes priority over a queued ordinary line
    if (candidate.priority === 'high') {
      if (this.pendingCue && this.pendingCue.priority === 'ordinary') {
        this.pendingCue = null;
      }
      if (!this.canShowPriority('high', nowMs, candidate.trigger)) return;

      if (!this.activeCue && nowMs >= candidate.earliestShowAtMs) {
        this.activateCandidate(candidate, nowMs);
      } else {
        // Queue only if the active pop-up will finish before this reaction goes stale
        const activeRemaining = this.activeCue
          ? this.activeCue.startedAtMs + this.activeCue.plan.totalDurationMs - nowMs
          : 0;
        if (activeRemaining <= STALE_REACTION_MAX_AGE_MS) {
          this.pendingCue = candidate;
        }
      }
      return;
    }

    // Ordinary candidate: check cap, 18s minimum gap, and repeat variety
    if (!this.canShowPriority('ordinary', nowMs, candidate.trigger)) return;

    // Never replace a queued high-priority late lead change with an ordinary line
    if (this.pendingCue && this.pendingCue.priority === 'high') return;

    if (!this.activeCue && nowMs >= candidate.earliestShowAtMs) {
      this.activateCandidate(candidate, nowMs);
      return;
    }

    // Only keep a single pending slot if it will actually show before becoming stale
    const activeRemaining = this.activeCue
      ? this.activeCue.startedAtMs + this.activeCue.plan.totalDurationMs - nowMs
      : 0;
    const waitMs = Math.max(activeRemaining, candidate.earliestShowAtMs - nowMs);
    if (waitMs <= STALE_REACTION_MAX_AGE_MS) {
      this.pendingCue = candidate;
    }
  }

  private activateCandidate(
    candidate: PendingCommentatorCandidate,
    nowMs: number,
  ): void {
    const charManifest = this.manifest.commentators[candidate.faction];
    const plan = buildCommentatorTimingPlan(
      candidate.reactionClip,
      candidate.caption,
      this.manifest,
    );

    if (candidate.priority === 'ordinary') {
      this.ordinaryShownCount += 1;
    } else if (candidate.priority === 'high') {
      this.highPriorityUsedCount += 1;
    }
    this.lastTriggerShownMs.set(candidate.trigger, nowMs);

    this.activeCue = {
      id: candidate.id,
      eventKey: candidate.eventKey,
      faction: candidate.faction,
      name: charManifest.name,
      role: charManifest.role,
      trigger: candidate.trigger,
      caption: candidate.caption,
      priority: candidate.priority,
      startedAtMs: nowMs,
      plan,
      usesExistingWelcomeAudio: candidate.usesExistingWelcomeAudio,
    };
  }
}
