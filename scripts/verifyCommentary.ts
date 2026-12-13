import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  CommentaryDirector,
  MISS_CONFIRM_DELAY_MS,
  ORDINARY_MATCH_CAP,
  ORDINARY_MIN_GAP_MS,
} from '../src/commentary/commentaryDirector';
import {
  buildCommentatorTimingPlan,
  COMMENTATOR_ATLAS_URLS,
  computeFrameSpritePlacement,
  evaluateCommentatorAnimation,
  getClipDurationMs,
  type CommentatorsManifest,
} from '../src/commentary/commentatorManifest';
import { MatchEngine } from '../src/game/engine';
import { getGoalCenter } from '../src/game/hexPitch';
import type { GameEvent, MatchSnapshot } from '../src/game/types';

function loadDiskManifest(): CommentatorsManifest {
  const raw = fs.readFileSync(
    path.resolve('public/assets/aistudio/commentators_9d873e9a.json'),
    'utf8',
  );
  return JSON.parse(raw) as CommentatorsManifest;
}

function makeBaseSnapshot(overrides: Partial<MatchSnapshot> = {}): MatchSnapshot {
  const engine = new MatchEngine({ humanFactions: ['rock'], seed: 1337 });
  engine.consumeEvents();
  const snap = engine.getSnapshot(false);
  return {
    ...snap,
    tick: 100,
    phase: 'playing',
    clockSec: 140,
    scores: { rock: 0, paper: 0, scissors: 0 },
    ...overrides,
  };
}

async function run(): Promise<void> {
  const manifest = loadDiskManifest();

  // 1. Verify supplied PNG atlases exist, are RGBA, and match manifest 1536x1024
  for (const faction of ['rock', 'paper', 'scissors'] as const) {
    const rel = COMMENTATOR_ATLAS_URLS[faction].replace(/^\//, '');
    const buf = fs.readFileSync(path.resolve('public', rel));
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    const colorType = buf[25];
    assert.equal(width, manifest.atlas.width, `${faction} atlas width mismatch`);
    assert.equal(height, manifest.atlas.height, `${faction} atlas height mismatch`);
    assert.equal(colorType, 6, `${faction} atlas must be RGBA PNG`);
  }
  console.log('✓ 1. Supplied PNG atlases match commentators.json (1536x1024 RGBA)');

  // 2. Verify bottom-centre pivot alignment across all 6 frames on desktop (128px) and mobile (80px)
  for (const size of [128, 80]) {
    const base = computeFrameSpritePlacement(0, size, manifest.atlas);
    for (let f = 1; f < 6; f++) {
      const p = computeFrameSpritePlacement(f, size, manifest.atlas);
      assert.equal(p.pivotLocalX, base.pivotLocalX, `pivot X drifted on frame ${f}`);
      assert.equal(p.pivotLocalY, base.pivotLocalY, `pivot Y drifted on frame ${f}`);
      assert.equal(p.pivotOriginXPercent, base.pivotOriginXPercent);
      assert.equal(p.pivotOriginYPercent, base.pivotOriginYPercent);
    }
  }
  console.log('✓ 2. Bottom-centre pivot (256, 500) stays strictly fixed across all 6 frames');

  // 3. Verify reaction lead-in -> mouth talk loop -> idle settle using manifest ms timings
  const planA = buildCommentatorTimingPlan('reaction_a', 'Clean finish by Rock.', manifest);
  const reactADur = getClipDurationMs(manifest.clips.reaction_a);
  assert.equal(planA.reactionDurationMs, reactADur);
  assert.equal(evaluateCommentatorAnimation(planA, 10, manifest).frameIndex, 0); // [0, 80]
  assert.equal(evaluateCommentatorAnimation(planA, 120, manifest).frameIndex, 4); // [4, 470]
  assert.equal(evaluateCommentatorAnimation(planA, 120, manifest).phase, 'reaction');
  // During talk phase, verify small (2) and wide (3) mouth frames animate at manifest timings
  const talkStart = planA.reactionDurationMs;
  const talkFrames = new Set<number>();
  for (let dt = 0; dt < 600; dt += 25) {
    const sample = evaluateCommentatorAnimation(planA, talkStart + dt, manifest);
    assert.equal(sample.phase, 'talk');
    talkFrames.add(sample.frameIndex);
  }
  assert.ok(talkFrames.has(2) && talkFrames.has(3), 'Talk loop must alternate small (2) and wide (3) mouth frames');
  // Before exit, must land on idle (frame 0)
  const settleSample = evaluateCommentatorAnimation(
    planA,
    planA.reactionDurationMs + planA.talkDurationMs + 50,
    manifest,
  );
  assert.equal(settleSample.phase, 'idle');
  assert.equal(settleSample.frameIndex, 0);
  assert.equal(
    evaluateCommentatorAnimation(planA, planA.totalDurationMs + 10, manifest).phase,
    'done',
  );
  console.log('✓ 3. Reaction lead-in -> talk mouth loop -> idle settle matches manifest timings');

  // 4. Verify all three commentators trigger for their intended broadcast roles with real context
  // 4a. Vance Sterling (Rock): Kickoff welcome (uses existing welcome audio), Clean goal, Big miss
  {
    const dir = new CommentaryDirector(manifest);
    const snap0 = makeBaseSnapshot({ tick: 0, clockSec: 180 });
    const welcomeEv: GameEvent = {
      id: 1,
      kind: 'announcement',
      x: 0,
      z: 0,
      label: 'Welcome to the Tesseract',
    };
    const cWelcome = dir.ingestSnapshot(snap0, [welcomeEv], 1000, 'test');
    assert.ok(cWelcome, 'Vance should appear on kickoff welcome');
    assert.equal(cWelcome.faction, 'rock');
    assert.equal(cWelcome.name, 'Vance Sterling');
    assert.equal(cWelcome.caption, 'Welcome to the Tesseract.');
    assert.equal(cWelcome.usesExistingWelcomeAudio, true);
    assert.equal(dir.getStats().ordinaryShownCount, 0, 'Welcome must not count toward 4-ordinary cap');

    // Clean goal after welcome finishes (not bank, not tight angle, not long range, not late lead change)
    const gcPaper = getGoalCenter('paper');
    const tGoal = 10_000;
    const shotEv: GameEvent = { id: 2, kind: 'shot', x: gcPaper.x * 0.65, z: gcPaper.z * 0.65, faction: 'rock' };
    dir.ingestSnapshot(makeBaseSnapshot({ tick: 200, clockSec: 150 }), [shotEv], tGoal - 300, 'test');
    const goalEv: GameEvent = {
      id: 3,
      kind: 'goal',
      x: gcPaper.x,
      z: gcPaper.z,
      faction: 'rock',
      loserFaction: 'paper',
      label: 'GOAL! ROCK SCORES ON PAPER',
    };
    const cGoal = dir.ingestSnapshot(
      makeBaseSnapshot({ tick: 220, clockSec: 148, scores: { rock: 1, paper: 0, scissors: 0 } }),
      [goalEv],
      tGoal,
      'test',
    );
    assert.ok(cGoal && cGoal.faction === 'rock' && cGoal.trigger === 'clean_goal');
    assert.ok(cGoal.caption.includes('Rock') && cGoal.caption.includes('Paper') && cGoal.caption.includes('R 1'));
    assert.ok(!cGoal.caption.includes('One touch'), 'Must not claim One touch without preceding pass');

    // Big miss (> 18s after clean goal ends)
    const tMiss = tGoal + cGoal.plan.totalDurationMs + ORDINARY_MIN_GAP_MS + 500;
    dir.ingestSnapshot(
      makeBaseSnapshot({ tick: 1500, clockSec: 115, scores: { rock: 1, paper: 0, scissors: 0 } }),
      [{ id: 4, kind: 'shot', x: 10, z: 0, faction: 'paper' }],
      tMiss - 350,
      'test',
    );
    dir.ingestSnapshot(
      makeBaseSnapshot({ tick: 1520, clockSec: 114, scores: { rock: 1, paper: 0, scissors: 0 } }),
      [{ id: 5, kind: 'wall_bank', x: 24, z: 12, wallEdge: 1 }],
      tMiss,
      'test',
    );
    const cMiss = dir.tick(tMiss + MISS_CONFIRM_DELAY_MS + 20);
    assert.ok(cMiss && cMiss.faction === 'rock' && cMiss.trigger === 'big_miss');
    assert.ok(cMiss.caption.includes('Paper'), 'Miss caption must name actual shooting faction');
    assert.ok(!/\bHe\b/.test(cMiss.caption), 'Must not invent unsupported gendered pronouns');
  }
  console.log('✓ 4a. Vance Sterling (Rock): Kickoff welcome, Clean goal, Big miss verified');

  // 4b. Dr. Mara Chen (Paper): Interception, Tactical reversal, Third-team turnover
  {
    const dir = new CommentaryDirector(manifest);
    // Interception
    const cInt = dir.ingestSnapshot(
      makeBaseSnapshot({ tick: 300, clockSec: 140 }),
      [
        {
          id: 10,
          kind: 'clash_intercept',
          x: 2,
          z: 3,
          faction: 'scissors',
          loserFaction: 'paper',
          actionType: 'cut_lane',
        },
      ],
      5_000,
      'test',
    );
    assert.ok(cInt && cInt.faction === 'paper' && cInt.name === 'Dr. Mara Chen' && cInt.trigger === 'interception');
    assert.ok(cInt.caption.includes('Scissors') && cInt.caption.includes('Paper'));

    // Tactical reversal (Rock Brace on Paper) after 18s gap
    const tRev = 5_000 + cInt.plan.totalDurationMs + ORDINARY_MIN_GAP_MS + 500;
    const cRev = dir.ingestSnapshot(
      makeBaseSnapshot({ tick: 1800, clockSec: 110 }),
      [
        {
          id: 11,
          kind: 'clash_reversal',
          x: 0,
          z: 0,
          faction: 'rock',
          loserFaction: 'paper',
          actionType: 'brace',
          benched: true,
        },
      ],
      tRev,
      'test',
    );
    assert.ok(cRev && cRev.faction === 'paper' && cRev.trigger === 'tactical_reversal');
    assert.ok(cRev.caption.includes('Rock') && cRev.caption.includes('Brace') && cRev.caption.includes('Paper'));

    // Third-team turnover (Rock & Scissors clash, Paper collects loose ball) after 18s gap
    const tTurn = tRev + cRev.plan.totalDurationMs + ORDINARY_MIN_GAP_MS + 500;
    const snapClash = makeBaseSnapshot({ tick: 3200, clockSec: 80 });
    snapClash.ball.carrierId = null;
    dir.ingestSnapshot(
      snapClash,
      [{ id: 12, kind: 'clash_pressure', x: 0, z: 0, faction: 'rock', loserFaction: 'scissors', actionType: 'shoulder_drive' }],
      tTurn,
      'test',
    );
    const snapCollect = makeBaseSnapshot({ tick: 3240, clockSec: 79 });
    const paperOutfielder = snapCollect.athletes.find((a) => a.faction === 'paper' && a.role !== 'gk')!;
    snapCollect.ball.carrierId = paperOutfielder.id;
    const cTurn = dir.ingestSnapshot(snapCollect, [], tTurn + 500, 'test');
    assert.ok(cTurn && cTurn.faction === 'paper' && cTurn.trigger === 'third_team_turnover');
    assert.ok(cTurn.caption.includes('Paper'), 'Third-team turnover must reference the actual 3rd team');
  }
  console.log('✓ 4b. Dr. Mara Chen (Paper): Interception, Tactical reversal, 3rd-team turnover verified');

  // 4c. Brix Kowalski (Scissors): Spectacular finish (bank shot), Dramatic reversal (Cross-Cut), Late lead change priority
  {
    const dir = new CommentaryDirector(manifest);
    const gcRock = getGoalCenter('rock');
    // Bank-shot spectacular finish
    dir.ingestSnapshot(
      makeBaseSnapshot({ tick: 400, clockSec: 135 }),
      [{ id: 20, kind: 'wall_bank', x: -18, z: 4, wallEdge: 5 }],
      5_000,
      'test',
    );
    const cSpec = dir.ingestSnapshot(
      makeBaseSnapshot({ tick: 430, clockSec: 134, scores: { rock: 0, paper: 1, scissors: 0 } }),
      [{ id: 21, kind: 'goal', x: gcRock.x, z: gcRock.z, faction: 'paper', loserFaction: 'rock' }],
      5_400,
      'test',
    );
    assert.ok(cSpec && cSpec.faction === 'scissors' && cSpec.name === 'Brix Kowalski' && cSpec.trigger === 'spectacular_finish');
    assert.ok(cSpec.caption.includes('Paper') && cSpec.caption.includes('Rock'));

    // Dramatic Cross-Cut reversal (Scissors vs Rock)
    const tCross = 5_400 + cSpec.plan.totalDurationMs + ORDINARY_MIN_GAP_MS + 500;
    const cCross = dir.ingestSnapshot(
      makeBaseSnapshot({ tick: 1900, clockSec: 100, scores: { rock: 0, paper: 1, scissors: 0 } }),
      [
        {
          id: 22,
          kind: 'clash_reversal',
          x: 0,
          z: 0,
          faction: 'scissors',
          loserFaction: 'rock',
          actionType: 'cross_cut',
          benched: true,
        },
      ],
      tCross,
      'test',
    );
    assert.ok(cCross && cCross.faction === 'scissors' && cCross.trigger === 'dramatic_reversal');
    assert.ok(cCross.caption.includes('Rock never saw the cut'), 'Scissors Cross-Cut on Rock uses exact authored call');

    // Late lead change takes priority over a queued ordinary line (even inside the 18s ordinary cooldown!)
    const tLateBase = tCross + cCross.plan.totalDurationMs + ORDINARY_MIN_GAP_MS + 500;
    // Queue an ordinary big miss (delayed 450ms)
    dir.ingestSnapshot(
      makeBaseSnapshot({ tick: 4000, clockSec: 22, scores: { rock: 1, paper: 1, scissors: 1 } }),
      [{ id: 23, kind: 'shot', x: 8, z: 0, faction: 'rock' }],
      tLateBase - 200,
      'test',
    );
    dir.ingestSnapshot(
      makeBaseSnapshot({ tick: 4010, clockSec: 21, scores: { rock: 1, paper: 1, scissors: 1 } }),
      [{ id: 24, kind: 'wall_bank', x: 24, z: 10, wallEdge: 1 }],
      tLateBase,
      'test',
    );
    // Before miss fires, Scissors scores a late lead-changing goal!
    const cLate = dir.ingestSnapshot(
      makeBaseSnapshot({ tick: 4015, clockSec: 20, scores: { rock: 1, paper: 1, scissors: 2 } }),
      [{ id: 25, kind: 'goal', x: gcRock.x, z: gcRock.z, faction: 'scissors', loserFaction: 'rock' }],
      tLateBase + 100,
      'test',
    );
    assert.ok(cLate && cLate.faction === 'scissors' && cLate.trigger === 'late_lead_change');
    assert.ok(cLate.caption.includes('Scissors') && cLate.caption.includes('S 2'));
    // Confirm the queued ordinary miss was dropped and does NOT play after the late lead change
    const afterLate = dir.tick(tLateBase + 100 + cLate.plan.totalDurationMs + 50);
    assert.equal(afterLate, null, 'Queued ordinary line must not stack behind late lead change');
  }
  console.log('✓ 4c. Brix Kowalski (Scissors): Spectacular finish, Dramatic reversal, Late lead-change priority verified');

  // 5. Verify 18s minimum gap & 4-ordinary-line cap (in addition to Vance's welcome)
  {
    const dir = new CommentaryDirector(manifest);
    dir.ingestSnapshot(
      makeBaseSnapshot({ tick: 0, clockSec: 180 }),
      [{ id: 1, kind: 'announcement', x: 0, z: 0, label: 'Welcome to the Tesseract' }],
      0,
      'cap_test',
    );
    let now = 5_000;
    let shown = 0;
    for (let i = 0; i < 8; i++) {
      // Try firing inside cooldown first — must be suppressed after first shown!
      if (i > 0) {
        const blocked = dir.ingestSnapshot(
          makeBaseSnapshot({ tick: 100 + i * 200, clockSec: 170 - i * 18 }),
          [
            {
              id: 100 + i * 2,
              kind: 'clash_intercept',
              x: 0,
              z: 0,
              faction: 'scissors',
              loserFaction: 'paper',
              actionType: 'cut_lane',
            },
          ],
          now - 5_000,
          'cap_test',
        );
        assert.equal(blocked, null, 'Ordinary pop-up inside 18s minimum gap must be suppressed');
      }

      const cue = dir.ingestSnapshot(
        makeBaseSnapshot({ tick: 150 + i * 200, clockSec: 165 - i * 18 }),
        [
          {
            id: 101 + i * 2,
            kind: 'clash_intercept',
            x: 0,
            z: 0,
            faction: 'scissors',
            loserFaction: 'paper',
            actionType: 'cut_lane',
          },
        ],
        now,
        'cap_test',
      );
      if (cue) {
        shown++;
        now += cue.plan.totalDurationMs + ORDINARY_MIN_GAP_MS + 100;
      } else {
        now += 22_000;
      }
    }
    assert.equal(shown, ORDINARY_MATCH_CAP, 'Must cap ordinary pop-ups at exactly 4 per 3-minute match');
    assert.equal(dir.getStats().ordinaryShownCount, ORDINARY_MATCH_CAP);
    assert.equal(dir.getStats().welcomeShown, true);
  }
  console.log('✓ 5. 18-second minimum gap & 4-ordinary-line cap (+ welcome) strictly enforced');

  // 6. Verify online snapshot deduplication & clean reset on rematch / leave room
  {
    const dir = new CommentaryDirector(manifest);
    const snapA = makeBaseSnapshot({
      tick: 420,
      clockSec: 120,
      scores: { rock: 0, paper: 1, scissors: 0 },
    });
    const evGoal: GameEvent = {
      id: 77,
      kind: 'goal',
      x: 20,
      z: 0,
      faction: 'paper',
      loserFaction: 'rock',
    };
    const first = dir.ingestSnapshot(snapA, [evGoal], 10_000, 'room:ABCD');
    assert.ok(first, 'First delivery of online event 77 should trigger pop-up');

    // Expire first pop-up and wait past 18s cooldown, then replay the EXACT SAME online snapshot/event ID!
    const tReplay = 10_000 + first.plan.totalDurationMs + ORDINARY_MIN_GAP_MS + 2_000;
    const second = dir.ingestSnapshot(snapA, [evGoal], tReplay, 'room:ABCD');
    assert.equal(second, null, 'Repeated online event ID in later snapshot must NOT create a second pop-up');
    assert.equal(dir.getStats().ordinaryShownCount, 1);

    // Online rematch detection (tick drops back to 0): clears state & allows fresh welcome once
    const rematchSnap = makeBaseSnapshot({ tick: 0, clockSec: 180 });
    const rematchWelcome: GameEvent = {
      id: 1,
      kind: 'announcement',
      x: 0,
      z: 0,
      label: 'Welcome to the Tesseract',
    };
    const rCue = dir.ingestSnapshot(rematchSnap, [rematchWelcome], tReplay + 500, 'room:ABCD');
    assert.ok(rCue && rCue.trigger === 'kickoff_welcome');
    assert.equal(dir.getStats().ordinaryShownCount, 0, 'Rematch must reset ordinary pop-up count');
    // Replaying rematch snapshot must NOT duplicate kickoff welcome
    const rDup = dir.ingestSnapshot(
      rematchSnap,
      [rematchWelcome],
      tReplay + 500 + rCue.plan.totalDurationMs + 500,
      'room:ABCD',
    );
    assert.equal(rDup, null, 'Repeated online kickoff snapshot must only generate one welcome pop-up');

    // Leaving room clears active pop-up cleanly
    dir.reset('leave_room');
    assert.equal(dir.getActiveCue(), null);
  }
  console.log('✓ 6. Online snapshot deduplication & rematch/leave-room state reset verified');

  // 7. Verify full 3-minute MatchEngine match piped into CommentaryDirector (presentation-only & pacing)
  {
    const engine = new MatchEngine({ humanFactions: [], seed: 2025 });
    const dir = new CommentaryDirector(manifest);
    const seenCues: Array<{
      id: string;
      faction: string;
      trigger: string;
      priority: string;
      startedAtMs: number;
      endedAtMs: number;
      caption: string;
    }> = [];
    const seenIds = new Set<string>();

    let simMs = 0;
    const initEvents = engine.consumeEvents();
    const initCue = dir.ingestSnapshot(engine.getSnapshot(false), initEvents, simMs, 'sim2025');
    if (initCue && !seenIds.has(initCue.id)) {
      seenIds.add(initCue.id);
      seenCues.push({
        id: initCue.id,
        faction: initCue.faction,
        trigger: initCue.trigger,
        priority: initCue.priority,
        startedAtMs: initCue.startedAtMs,
        endedAtMs: initCue.startedAtMs + initCue.plan.totalDurationMs,
        caption: initCue.caption,
      });
    }

    const dt = 1 / 60;
    for (let step = 0; step < 180 * 60 + 300; step++) {
      if (engine.phase === 'finished') break;
      engine.step(dt, {});
      simMs += dt * 1000;
      const evs = engine.consumeEvents();
      const snap = engine.getSnapshot(false);
      const cue = dir.ingestSnapshot(snap, evs, simMs, 'sim2025');
      if (cue && !seenIds.has(cue.id)) {
        seenIds.add(cue.id);
        seenCues.push({
          id: cue.id,
          faction: cue.faction,
          trigger: cue.trigger,
          priority: cue.priority,
          startedAtMs: cue.startedAtMs,
          endedAtMs: cue.startedAtMs + cue.plan.totalDurationMs,
          caption: cue.caption,
        });
      }
    }

    const welcomes = seenCues.filter((c) => c.trigger === 'kickoff_welcome');
    const ordinaries = seenCues.filter((c) => c.priority === 'ordinary');
    assert.equal(welcomes.length, 1, 'Full 3-minute match must produce exactly 1 kickoff welcome');
    assert.ok(ordinaries.length >= 1 && ordinaries.length <= ORDINARY_MATCH_CAP, `Expected 1..4 ordinary cues, got ${ordinaries.length}`);
    for (let i = 1; i < ordinaries.length; i++) {
      const gap = ordinaries[i].startedAtMs - ordinaries[i - 1].endedAtMs;
      assert.ok(gap >= ORDINARY_MIN_GAP_MS - 1, `Ordinary gap ${gap.toFixed(0)}ms violated 18000ms minimum`);
    }
    console.log(
      `✓ 7. Full 3-min MatchEngine run (seed 2025): 1 welcome + ${ordinaries.length} ordinary pop-ups (${ordinaries.map((c) => `${c.faction}:${c.trigger}`).join(', ')})`,
    );
  }

  // 8. Verify kickoff plays strictly ONE welcome audio cue, and muted mode suppresses audio while keeping captions
  {
    const spoken: string[] = [];
    const fakeWindow = {
      speechSynthesis: {
        cancel: () => {},
        speak: (u: { text: string }) => {
          spoken.push(u.text);
        },
      },
    };
    const origWindow = (globalThis as Record<string, unknown>).window;
    const origUtter = (globalThis as Record<string, unknown>).SpeechSynthesisUtterance;
    (globalThis as Record<string, unknown>).window = fakeWindow;
    (globalThis as Record<string, unknown>).SpeechSynthesisUtterance = class {
      public text: string;
      public rate = 1;
      public pitch = 1;
      public volume = 1;
      constructor(t: string) {
        this.text = t;
      }
    };

    try {
      const { StadiumAudio } = await import('../src/game/audio');
      const audio = new StadiumAudio();
      const dir = new CommentaryDirector(manifest);
      const welcomeEv: GameEvent = {
        id: 1,
        kind: 'announcement',
        x: 0,
        z: 0,
        label: 'Welcome to the Tesseract',
      };

      // Unmuted kickoff: 1 audio welcome + 1 Vance pop-up
      audio.playEvent(welcomeEv);
      const cueUnmuted = dir.ingestSnapshot(makeBaseSnapshot({ tick: 0, clockSec: 180 }), [welcomeEv], 1000, 'a1');
      assert.equal(spoken.length, 1, 'Kickoff must speak exactly ONE welcome');
      assert.equal(spoken[0], 'Welcome to the Tesseract');
      assert.ok(cueUnmuted && cueUnmuted.caption === 'Welcome to the Tesseract.');

      // Muted kickoff: 0 audio welcomes, Vance caption & reading-duration mouth loop STILL active
      spoken.length = 0;
      audio.setMuted(true);
      dir.reset('a2');
      audio.playEvent(welcomeEv);
      const cueMuted = dir.ingestSnapshot(makeBaseSnapshot({ tick: 0, clockSec: 180 }), [welcomeEv], 2000, 'a2');
      assert.equal(spoken.length, 0, 'Muted kickoff must play zero speech');
      assert.ok(cueMuted && cueMuted.caption === 'Welcome to the Tesseract.');
      assert.ok(cueMuted.plan.talkDurationMs >= 1350, 'Muted caption must time mouth loop to reading duration');
    } finally {
      if (origWindow === undefined) delete (globalThis as Record<string, unknown>).window;
      else (globalThis as Record<string, unknown>).window = origWindow;
      if (origUtter === undefined) delete (globalThis as Record<string, unknown>).SpeechSynthesisUtterance;
      else (globalThis as Record<string, unknown>).SpeechSynthesisUtterance = origUtter;
    }
  }
  console.log('✓ 8. Kickoff plays strictly one welcome; captions & mouth loop work while muted');

  // 9. Verify rendered CommentatorOverlay DOM: non-interactive (pointer-events-none), fixed pivot across frames, mobile position above touch controls
  {
    const React = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const { CommentatorOverlay } = await import('../src/components/CommentatorOverlay');

    const cue = {
      id: 'cue_render',
      eventKey: 'test:1',
      faction: 'paper' as const,
      name: 'Dr. Mara Chen',
      role: 'Calm tactical analyst',
      trigger: 'interception' as const,
      caption: 'Scissors read Paper’s pass early — clean Cut the Lane.',
      priority: 'ordinary' as const,
      startedAtMs: 0,
      plan: buildCommentatorTimingPlan('reaction_a', 'Scissors read Paper’s pass early — clean Cut the Lane.', manifest),
      usesExistingWelcomeAudio: false,
    };

    const sampleTimes = [10, 120, 600, 900, 1020, cue.plan.reactionDurationMs + cue.plan.talkDurationMs + 50];
    const observedPivots = new Set<string>();
    const observedFrames = new Set<string>();

    for (const t of sampleTimes) {
      const htmlDesktop = renderToStaticMarkup(
        React.createElement(CommentatorOverlay, {
          cue,
          manifest,
          showTouchControls: false,
          nowMs: t,
        }),
      );
      assert.ok(htmlDesktop.includes('pointer-events-none'), 'Overlay must be strictly non-interactive');
      assert.ok(htmlDesktop.includes('Dr. Mara Chen'));
      assert.ok(htmlDesktop.includes('bottom-[4.75rem] right-4'), 'Desktop overlay must anchor in bottom corner');

      const pivotMatch = htmlDesktop.match(/data-pivot-x="([^"]+)" data-pivot-y="([^"]+)"/);
      assert.ok(pivotMatch, 'Portrait must expose pivot coordinates');
      observedPivots.add(`${pivotMatch[1]},${pivotMatch[2]}`);

      const frameMatch = htmlDesktop.match(/data-commentator-frame="(\d+)"/);
      assert.ok(frameMatch);
      observedFrames.add(frameMatch[1]);
    }

    assert.equal(observedPivots.size, 1, 'Bottom-centre pivot must stay identical across all sampled frames');
    assert.ok(observedFrames.size >= 4, `Expected multiple animated frames (reaction + talk + idle), got ${observedFrames.size}`);

    // Mobile / Touch Controls layout: compact & positioned above touch controls (bottom-[9.5rem]) + pointer-events-none
    const htmlMobile = renderToStaticMarkup(
      React.createElement(CommentatorOverlay, {
        cue,
        manifest,
        showTouchControls: true,
        nowMs: 1000,
      }),
    );
    assert.ok(htmlMobile.includes('pointer-events-none'), 'Mobile overlay must never block simultaneous touch controls');
    assert.ok(htmlMobile.includes('bottom-[9.5rem]'), 'Mobile overlay must sit compactly above touch controls');
    assert.ok(htmlMobile.includes('width:80px;height:80px'), 'Mobile portrait must use compact 80px size');
  }
  console.log('✓ 9. Rendered overlay verified: fixed pivot across frames, non-interactive, compact above mobile touch controls');

  // 10. Verify live dev server serves manifest JSON & all 3 PNG atlases with HTTP 200
  {
    const urls = [
      'http://127.0.0.1:3000/assets/aistudio/commentators_9d873e9a.json',
      'http://127.0.0.1:3000/assets/aistudio/rock_e9dcadcb.png',
      'http://127.0.0.1:3000/assets/aistudio/paper_08b92174.png',
      'http://127.0.0.1:3000/assets/aistudio/scissors_14021490.png',
    ];
    for (const url of urls) {
      const res = await fetch(url);
      assert.equal(res.status, 200, `Asset ${url} failed with HTTP ${res.status}`);
    }
  }
  console.log('✓ 10. Live dev server serves commentators.json and all 3 PNG atlases (HTTP 200)');

  console.log('\nALL CLAYMATION COMMENTATOR VERIFICATIONS PASSED!');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
