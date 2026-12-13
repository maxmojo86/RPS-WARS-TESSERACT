import assert from 'node:assert/strict';
import { MatchEngine, createEmptyInput } from '../src/game/engine';
import { clampInsideHexPitch, getGoalCenter, getGoalEdge, HEX_EDGES } from '../src/game/hexPitch';
import { TUNING, type FactionId } from '../src/game/tuning';

const DT = TUNING.FIXED_DT;

function stepN(
  engine: MatchEngine,
  n: number,
  inputs: Partial<Record<FactionId, ReturnType<typeof createEmptyInput>>> = {},
) {
  for (let i = 0; i < n; i++) {
    engine.step(DT, inputs);
  }
}

function skipKickoff(engine: MatchEngine) {
  stepN(engine, Math.ceil(TUNING.KICKOFF_HOLD_SEC / DT) + 2);
  assert.equal(engine.phase, 'playing', 'Match should enter playing phase after kickoff');
}

function clearAwayOthers(engine: MatchEngine, keepIds: string[]) {
  const keep = new Set(keepIds);
  for (const a of engine.athletes) {
    if (!keep.has(a.id)) {
      a.x = -25;
      a.z = -25;
      a.vx = 0;
      a.vz = 0;
      a.actionType = 'none';
      a.actionPhase = 'none';
      a.actionTargetId = null;
      a.chargingHoldSec = 0;
      a.chargeLockedTargetId = null;
      a.chargeLockedSkill = null;
    }
  }
}

function chargeUntilReady(
  engine: MatchEngine,
  faction: FactionId,
  aimX: number,
  aimZ: number,
  extraInputs: Partial<Record<FactionId, ReturnType<typeof createEmptyInput>>> = {},
) {
  const ticks = Math.ceil(TUNING.SIGNATURE_HOLD_MIN / DT) + 2;
  stepN(engine, ticks, {
    ...extraInputs,
    [faction]: { ...createEmptyInput(), moveX: aimX, moveZ: aimZ, action2Down: true },
  });
}

function runAllChecks() {
  // 1. Core Football: Switch, Pass + Auto-Switch, Wall Bank, Score Either Goal
  {
    const engine = new MatchEngine({ humanFactions: ['rock', 'paper', 'scissors'] });
    skipKickoff(engine);

    const initialSel = engine.managers.rock.selectedAthleteId;
    engine.step(DT, { rock: { ...createEmptyInput(), switchPressed: true } });
    assert.notEqual(engine.managers.rock.selectedAthleteId, initialSel, 'Q switch should switch outfielders');

    const passer = engine.athletesById.get('rock_9')!;
    const receiver = engine.athletesById.get('rock_10')!;
    clearAwayOthers(engine, [passer.id, receiver.id]);
    passer.x = 0;
    passer.z = 0;
    receiver.x = 9;
    receiver.z = 0;
    engine.managers.rock.selectedAthleteId = passer.id;
    engine.ball.carrierId = passer.id;
    engine.ball.x = passer.x + 1.2;
    engine.ball.z = passer.z;

    engine.step(DT, { rock: { ...createEmptyInput(), moveX: 1, moveZ: 0, action1Pressed: true } });
    assert.equal(engine.ball.carrierId, null, 'Pass should release ball');
    assert.equal(engine.ball.isGroundPass, true, 'Pass should set isGroundPass=true');
    assert.equal(engine.ball.livePassOriginFaction, 'rock', 'Pass should track origin faction');
    assert.equal(engine.ball.livePassOriginAthleteId, passer.id, 'Pass should track origin athlete');

    let received = false;
    for (let i = 0; i < 60; i++) {
      engine.step(DT, {});
      if (engine.ball.carrierId === receiver.id) {
        received = true;
        break;
      }
    }
    assert.equal(received, true, 'Teammate should receive completed pass');
    assert.equal(engine.managers.rock.selectedAthleteId, receiver.id, 'Auto-switch to pass receiver');

    // Bank off rebound wall
    const bottomWall = HEX_EDGES[3];
    engine.ball.carrierId = null;
    engine.ball.x = 0;
    engine.ball.z = bottomWall.midZ - 3.5;
    engine.ball.vx = 10;
    engine.ball.vz = 26;
    engine.ball.y = TUNING.BALL_RADIUS;
    engine.consumeEvents();
    stepN(engine, 20);
    assert.ok(engine.consumeEvents().some((e) => e.kind === 'wall_bank'), 'Ball banks off wall');
    assert.ok(engine.ball.vz < 0, 'Ball reflects inward');

    // Score into EITHER rival goal
    for (const rival of ['scissors', 'paper'] as FactionId[]) {
      const e2 = new MatchEngine({ humanFactions: ['rock', 'paper', 'scissors'] });
      skipKickoff(e2);
      const shooter = e2.athletesById.get('rock_9')!;
      clearAwayOthers(e2, [shooter.id]);
      const goal = getGoalCenter(rival);
      const edge = getGoalEdge(rival);
      shooter.x = goal.x - edge.outNormalX * 10;
      shooter.z = goal.z - edge.outNormalZ * 10;
      e2.managers.rock.selectedAthleteId = shooter.id;
      e2.ball.carrierId = shooter.id;
      e2.ball.x = shooter.x;
      e2.ball.z = shooter.z;
      e2.step(DT, {
        rock: { ...createEmptyInput(), moveX: edge.outNormalX, moveZ: edge.outNormalZ, action2Down: true },
      });
      stepN(e2, 45);
      assert.equal(e2.scores.rock, 1, `Rock scores into ${rival} goal`);
    }
    console.log('✓ 1. Core Football: Switch, Pass + Auto-Switch, Wall Bank, Score Either Goal');
  }

  // 2. SKILL 1 — ROCK -> SCISSORS: SHOULDER DRIVE (Pressure: success + Scissors Cross-Cut counter)
  {
    // Success: Rock locks Scissors, drives straight into committing Scissors -> bumps off ball, leaves loose, NO bench!
    const engine = new MatchEngine({ humanFactions: ['rock', 'paper', 'scissors'] });
    skipKickoff(engine);
    const rock = engine.athletesById.get('rock_9')!;
    const scissors = engine.athletesById.get('scissors_9')!;
    clearAwayOthers(engine, [rock.id, scissors.id]);

    rock.x = -3.8;
    rock.z = 0;
    scissors.x = 3.2;
    scissors.z = 0;
    engine.managers.rock.selectedAthleteId = rock.id;
    engine.managers.scissors.selectedAthleteId = scissors.id;
    engine.ball.carrierId = scissors.id;
    engine.ball.x = scissors.x;
    engine.ball.z = scissors.z;

    // Rock charges while aiming right at Scissors; Scissors sprints straight left toward Rock!
    chargeUntilReady(engine, 'rock', 1, 0, {
      scissors: { ...createEmptyInput(), moveX: -1, moveZ: 0 },
    });
    assert.equal(engine.managers.rock.lockedTargetId, scissors.id, 'Rock should lock Scissors');
    assert.equal(engine.managers.rock.lockedSkill, 'shoulder_drive', 'Locked skill must be Shoulder Drive');

    engine.consumeEvents();
    // Rock releases Shoulder Drive while Scissors continues committing straight into Rock's lane!
    engine.step(DT, {
      rock: { ...createEmptyInput(), moveX: 1, moveZ: 0, action2Down: false },
      scissors: { ...createEmptyInput(), moveX: -1, moveZ: 0 },
    });
    assert.equal(rock.actionType, 'shoulder_drive');

    stepN(engine, Math.ceil((TUNING.SHOULDER_DRIVE_WINDUP + TUNING.SHOULDER_DRIVE_ACTIVE) / DT) + 2, {
      scissors: { ...createEmptyInput(), moveX: -1, moveZ: 0 },
    });
    const evs = engine.consumeEvents();
    assert.ok(
      evs.some((e) => e.kind === 'clash_pressure' && e.actionType === 'shoulder_drive'),
      'Shoulder Drive must emit clash_pressure event',
    );
    assert.equal(engine.ball.carrierId, null, 'Shoulder Drive must bump Scissors off the ball and leave it loose');
    assert.equal(scissors.benchedTimer, 0, 'Pressure move Shoulder Drive must NEVER bench Scissors');
    assert.ok(scissors.staggerTimer > 0.1, 'Shoulder Drive should stagger Scissors');

    // Failure + Counter: Rock misses Shoulder Drive (or Scissors cuts across Rock's shoulder with Cross-Cut -> Reversal!)
    const eFail = new MatchEngine({ humanFactions: ['rock', 'paper', 'scissors'] });
    skipKickoff(eFail);
    const r2 = eFail.athletesById.get('rock_9')!;
    const s2 = eFail.athletesById.get('scissors_9')!;
    clearAwayOthers(eFail, [r2.id, s2.id]);
    r2.x = -0.6;
    r2.z = 0;
    s2.x = 0.2;
    s2.z = 3.0;
    eFail.ball.carrierId = null;
    eFail.ball.x = 0;
    eFail.ball.z = 0;

    // Rock commits Shoulder Drive straight (+X), Scissors cuts diagonally across Rock's shoulder with Cross-Cut
    eFail.triggerAthleteAction(r2, 'shoulder_drive', 1, 0, s2.id);
    eFail.triggerAthleteAction(s2, 'cross_cut', -0.35, -0.94, r2.id);
    eFail.consumeEvents();
    stepN(eFail, Math.ceil((TUNING.SHOULDER_DRIVE_WINDUP + 0.12) / DT) + 2);
    const failEvs = eFail.consumeEvents();
    assert.ok(
      failEvs.some((e) => e.kind === 'clash_reversal' && e.actionType === 'cross_cut'),
      'Scissors Cross-Cut across Rock shoulder must beat Shoulder Drive (Reversal > Pressure)!',
    );
    assert.ok(r2.benchedTimer > 9.0, 'Scissors Cross-Cut must bench Rock for 10s');
    assert.equal(s2.benchedTimer, 0, 'Scissors must stay upright');

    // Also verify Scissors punishing a WHIFFED Shoulder Drive during Rock's recovery!
    const eRec = new MatchEngine({ humanFactions: ['rock', 'paper', 'scissors'] });
    skipKickoff(eRec);
    const r3 = eRec.athletesById.get('rock_9')!;
    const s3 = eRec.athletesById.get('scissors_9')!;
    clearAwayOthers(eRec, [r3.id, s3.id]);
    r3.x = -5.0;
    r3.z = 0;
    s3.x = -0.2;
    s3.z = 3.2;
    eRec.ball.x = 0;
    eRec.ball.z = 0;
    eRec.triggerAthleteAction(r3, 'shoulder_drive', 1, 0, s3.id);
    // Wait until Rock finishes active drive with forward momentum and enters recovery
    stepN(eRec, Math.ceil((TUNING.SHOULDER_DRIVE_WINDUP + TUNING.SHOULDER_DRIVE_ACTIVE) / DT) + 1);
    assert.equal(r3.actionPhase, 'recovery', 'Missed Shoulder Drive enters recovery with forward momentum');
    assert.ok(r3.vx > 2.0, 'Missed Shoulder Drive retains forward momentum into recovery');
    eRec.triggerAthleteAction(s3, 'cross_cut', 0, -1, r3.id);
    stepN(eRec, Math.ceil(TUNING.SCISSORS_WINDUP / DT) + 6);
    assert.ok(r3.benchedTimer > 9.0, 'Scissors Cross-Cut punishes missed Shoulder Drive in recovery!');

    console.log('✓ 2. Rock -> Scissors Shoulder Drive: pressure bump works (no bench), Scissors Cross-Cut punishes/counters');
  }

  // 3. SKILL 2 — PAPER -> ROCK: WRAP (Pressure: flank pull vs Rock turning/staying mobile + collision boundaries)
  {
    // Success: Paper steers to planted/recovering Rock's flank and pulls ball loose (NO bench!)
    const engine = new MatchEngine({ humanFactions: ['rock', 'paper', 'scissors'] });
    skipKickoff(engine);
    const paper = engine.athletesById.get('paper_9')!;
    const rock = engine.athletesById.get('rock_9')!;
    clearAwayOthers(engine, [paper.id, rock.id]);

    rock.x = 0;
    rock.z = 0;
    rock.facingX = 1;
    rock.facingZ = 0;
    rock.vx = 0;
    rock.vz = 0;
    paper.x = -0.4;
    paper.z = 4.2;
    engine.managers.paper.selectedAthleteId = paper.id;
    engine.ball.carrierId = rock.id;
    engine.ball.x = rock.x + 1.2;
    engine.ball.z = rock.z;

    // Paper charges & locks Rock while positioned on Rock's exposed flank (+Z)
    chargeUntilReady(engine, 'paper', 0, -1);
    assert.equal(engine.managers.paper.lockedTargetId, rock.id);
    assert.equal(engine.managers.paper.lockedSkill, 'paper_wrap');

    engine.consumeEvents();
    engine.step(DT, {
      paper: { ...createEmptyInput(), moveX: 0, moveZ: -1, action2Down: false },
    });
    assert.equal(paper.actionType, 'paper_wrap');

    stepN(engine, Math.ceil((TUNING.PAPER_PRESSURE_WINDUP + TUNING.PAPER_PRESSURE_ACTIVE) / DT) + 2);
    const evs = engine.consumeEvents();
    assert.ok(
      evs.some((e) => e.kind === 'clash_pressure' && e.actionType === 'paper_wrap'),
      'Paper Wrap on planted Rock flank must trigger clash_pressure',
    );
    assert.equal(engine.ball.carrierId, null, 'Paper Wrap must pull ball loose');
    assert.equal(rock.benchedTimer, 0, 'Pressure move Paper Wrap must NEVER bench Rock');
    // Verify collision separation: Paper did NOT pass through Rock!
    const sepDist = Math.hypot(paper.x - rock.x, paper.z - rock.z);
    assert.ok(sepDist >= TUNING.ATHLETE_RADIUS * 1.9, `Paper must not pass through Rock (dist=${sepDist.toFixed(2)})`);

    // Failure: Rock denies Wrap by staying mobile and turning frontally toward Paper!
    const eDeny = new MatchEngine({ humanFactions: ['rock', 'paper', 'scissors'] });
    skipKickoff(eDeny);
    const p2 = eDeny.athletesById.get('paper_9')!;
    const r2 = eDeny.athletesById.get('rock_9')!;
    clearAwayOthers(eDeny, [p2.id, r2.id]);
    r2.x = 0;
    r2.z = 0;
    r2.facingX = 0;
    r2.facingZ = 1; // Facing Paper!
    p2.x = 0;
    p2.z = 3.6;
    eDeny.managers.rock.selectedAthleteId = r2.id;
    eDeny.managers.paper.selectedAthleteId = p2.id;
    eDeny.ball.carrierId = r2.id;
    eDeny.ball.x = r2.x;
    eDeny.ball.z = r2.z + 1.2;

    eDeny.triggerAthleteAction(p2, 'paper_wrap', 0, -1, r2.id);
    eDeny.consumeEvents();
    // Rock stays mobile and turns toward Paper!
    stepN(eDeny, Math.ceil((TUNING.PAPER_PRESSURE_WINDUP + TUNING.PAPER_PRESSURE_ACTIVE) / DT) + 2, {
      rock: { ...createEmptyInput(), moveX: 0.35, moveZ: 0.94 },
    });
    const denyEvs = eDeny.consumeEvents();
    assert.equal(
      denyEvs.some((e) => e.kind === 'clash_pressure'),
      false,
      'Mobile Rock turning toward Paper must deny Paper Wrap!',
    );
    assert.equal(eDeny.ball.carrierId, r2.id, 'Rock keeps possession when denying Paper Wrap');

    // Verify wall boundary keeps Paper inside hex pitch even when wrapping near a wall!
    const wallPos = clampInsideHexPitch(0, HEX_EDGES[3].midZ + 5, TUNING.ATHLETE_RADIUS);
    assert.ok(wallPos.z <= HEX_EDGES[3].midZ - TUNING.ATHLETE_RADIUS + 0.05, 'Hex wall clamps Paper cleanly');

    console.log('✓ 3. Paper -> Rock Wrap: flank pull works (no bench), mobile turning Rock denies it, collisions hold');
  }

  // 4. SKILL 3 — SCISSORS -> PAPER: CUT THE LANE (Real pass vs Fake pass, Shot, 3rd-team pass, Late release)
  {
    // Success: Scissors locks Paper, dashes across live ground pass from locked Paper -> intercepts with controllable first touch!
    const engine = new MatchEngine({ humanFactions: ['rock', 'paper', 'scissors'] });
    skipKickoff(engine);
    const scissors = engine.athletesById.get('scissors_9')!;
    const paperPasser = engine.athletesById.get('paper_9')!;
    const paperRecv = engine.athletesById.get('paper_10')!;
    clearAwayOthers(engine, [scissors.id, paperPasser.id, paperRecv.id]);

    paperPasser.x = -7;
    paperPasser.z = 0;
    paperRecv.x = 7;
    paperRecv.z = 0;
    scissors.x = 0;
    scissors.z = 4.2;
    engine.managers.paper.selectedAthleteId = paperPasser.id;
    engine.managers.scissors.selectedAthleteId = scissors.id;
    engine.ball.carrierId = paperPasser.id;
    engine.ball.x = paperPasser.x + 1.2;
    engine.ball.z = paperPasser.z;

    // Scissors charges & locks paperPasser
    const toPaperX = paperPasser.x - scissors.x;
    const toPaperZ = paperPasser.z - scissors.z;
    const dLen = Math.hypot(toPaperX, toPaperZ);
    chargeUntilReady(engine, 'scissors', toPaperX / dLen, toPaperZ / dLen);
    assert.equal(engine.managers.scissors.lockedTargetId, paperPasser.id);
    assert.equal(engine.managers.scissors.lockedSkill, 'cut_lane');

    // Paper fires ground pass toward paperRecv (+X); Scissors steers perpendicular (-Z) & releases Cut the Lane!
    engine.consumeEvents();
    engine.step(DT, {
      paper: { ...createEmptyInput(), moveX: 1, moveZ: 0, action1Pressed: true },
      scissors: { ...createEmptyInput(), moveX: 0, moveZ: -1, action2Down: false },
    });
    assert.equal(scissors.actionType, 'cut_lane');

    let intercepted = false;
    for (let i = 0; i < 25; i++) {
      engine.step(DT, {});
      if (engine.ball.carrierId === scissors.id) {
        intercepted = true;
        break;
      }
    }
    const evs = engine.consumeEvents();
    assert.equal(intercepted, true, 'Scissors Cut the Lane must intercept live ground pass from locked Paper');
    assert.ok(
      evs.some((e) => e.kind === 'clash_intercept' && e.actionType === 'cut_lane'),
      'Should emit clash_intercept event',
    );
    assert.ok(scissors.vz < -5.0, 'Interception must grant controllable first touch in cut direction (-Z)');
    assert.equal(paperPasser.benchedTimer, 0, 'Pressure move Cut the Lane must NEVER bench Paper');

    // Failure A: FAKE PASS (Paper keeps ball instead of passing) -> Cut the Lane whiffs into recovery!
    const eFake = new MatchEngine({ humanFactions: ['rock', 'paper', 'scissors'] });
    skipKickoff(eFake);
    const sFake = eFake.athletesById.get('scissors_9')!;
    const pFake = eFake.athletesById.get('paper_9')!;
    clearAwayOthers(eFake, [sFake.id, pFake.id]);
    pFake.x = -7;
    pFake.z = 0;
    sFake.x = 0;
    sFake.z = 4.0;
    eFake.ball.carrierId = pFake.id;
    eFake.ball.x = pFake.x;
    eFake.ball.z = pFake.z;
    eFake.triggerAthleteAction(sFake, 'cut_lane', 0, -1, pFake.id);
    stepN(eFake, Math.ceil((TUNING.CUT_LANE_WINDUP + TUNING.CUT_LANE_ACTIVE) / DT) + 1);
    assert.equal(eFake.ball.carrierId, pFake.id, 'Fake pass: Paper keeps ball');
    assert.equal(sFake.actionPhase, 'recovery', 'Fake pass: Scissors whiffs Cut the Lane into recovery');

    // Failure B: SHOT from locked Paper -> Cut the Lane CANNOT claim a shot!
    const eShot = new MatchEngine({ humanFactions: ['rock', 'paper', 'scissors'] });
    skipKickoff(eShot);
    const sShot = eShot.athletesById.get('scissors_9')!;
    const pShot = eShot.athletesById.get('paper_9')!;
    clearAwayOthers(eShot, [sShot.id, pShot.id]);
    pShot.x = -7;
    pShot.z = 0;
    sShot.x = 0;
    sShot.z = 3.2;
    eShot.ball.carrierId = pShot.id;
    eShot.ball.x = pShot.x;
    eShot.ball.z = pShot.z;
    eShot.executeShoot(pShot, 1, 0);
    assert.equal(eShot.ball.isGroundPass, false, 'Shots must NOT be marked as live ground passes');
    eShot.triggerAthleteAction(sShot, 'cut_lane', 0, -1, pShot.id);
    eShot.consumeEvents();
    stepN(eShot, 20);
    assert.equal(
      eShot.consumeEvents().some((e) => e.kind === 'clash_intercept'),
      false,
      'Cut the Lane must NOT intercept a shot!',
    );

    // Failure C: 3rd-FACTION PASS (Rock passes ground ball while Scissors locked Paper!) -> CANNOT claim Rock's pass!
    const e3rd = new MatchEngine({ humanFactions: ['rock', 'paper', 'scissors'] });
    skipKickoff(e3rd);
    const s3rd = e3rd.athletesById.get('scissors_9')!;
    const pLocked = e3rd.athletesById.get('paper_9')!;
    const rPasser = e3rd.athletesById.get('rock_9')!;
    const rRecv = e3rd.athletesById.get('rock_10')!;
    clearAwayOthers(e3rd, [s3rd.id, pLocked.id, rPasser.id, rRecv.id]);
    pLocked.x = -7;
    pLocked.z = -3;
    rPasser.x = -7;
    rPasser.z = 0;
    rRecv.x = 7;
    rRecv.z = 0;
    s3rd.x = 0;
    s3rd.z = 3.5;
    e3rd.ball.carrierId = rPasser.id;
    e3rd.ball.x = rPasser.x;
    e3rd.ball.z = rPasser.z;
    e3rd.executePass(rPasser, 1, 0);
    assert.equal(e3rd.ball.livePassOriginFaction, 'rock');
    e3rd.triggerAthleteAction(s3rd, 'cut_lane', 0, -1, pLocked.id);
    e3rd.consumeEvents();
    stepN(e3rd, 20);
    assert.equal(
      e3rd.consumeEvents().some((e) => e.kind === 'clash_intercept'),
      false,
      'Cut the Lane must NOT intercept a pass from the 3rd faction (Rock)!',
    );

    console.log('✓ 4. Scissors -> Paper Cut the Lane: real pass intercepted w/ first touch; fake/shot/3rd-team pass ignored');
  }

  // 5. SKILL 4 — ROCK -> PAPER: BRACE (Reversal: frontal counter vs holding, early bait, flanking)
  {
    const engine = new MatchEngine({ humanFactions: ['rock', 'paper', 'scissors'] });
    skipKickoff(engine);
    const rock = engine.athletesById.get('rock_9')!;
    const paper = engine.athletesById.get('paper_9')!;
    clearAwayOthers(engine, [rock.id, paper.id]);

    rock.x = -1.6;
    rock.z = 0;
    paper.x = 1.6;
    paper.z = 0;
    engine.ball.carrierId = paper.id;
    engine.ball.x = paper.x;
    engine.ball.z = paper.z;

    engine.triggerAthleteAction(rock, 'brace', 1, 0, paper.id);
    engine.triggerAthleteAction(paper, 'standard_clash', -1, 0, null);
    engine.consumeEvents();
    stepN(engine, Math.ceil(TUNING.STANDARD_WINDUP / DT) + 3);
    assert.ok(
      engine.consumeEvents().some((e) => e.kind === 'clash_reversal' && e.actionType === 'brace'),
      'Rock Brace reverses frontal Paper clash',
    );
    assert.ok(paper.benchedTimer > 9.0, 'Brace benches Paper for 10s');
    assert.equal(engine.ball.carrierId, null, 'Brace spills ball');

    // Failure A: Holding gives NO protection!
    const eHold = new MatchEngine({ humanFactions: ['rock', 'paper', 'scissors'] });
    skipKickoff(eHold);
    const rHold = eHold.athletesById.get('rock_9')!;
    const pAtt = eHold.athletesById.get('paper_9')!;
    clearAwayOthers(eHold, [rHold.id, pAtt.id]);
    rHold.x = -1.4;
    rHold.z = 0;
    pAtt.x = 1.4;
    pAtt.z = 0;
    eHold.ball.x = 0;
    eHold.ball.z = 0;
    eHold.managers.rock.selectedAthleteId = rHold.id;
    eHold.triggerAthleteAction(pAtt, 'standard_clash', -1, 0);
    stepN(eHold, Math.ceil(TUNING.STANDARD_WINDUP / DT) + 4, {
      rock: { ...createEmptyInput(), moveX: 1, moveZ: 0, action2Down: true },
    });
    assert.ok(rHold.knockdownTimer > 0.3, 'Merely holding Clash provides zero protection');

    // Failure B: Paper baits an early Brace, waits out active window, punishes recovering Rock!
    const eBait = new MatchEngine({ humanFactions: ['rock', 'paper', 'scissors'] });
    skipKickoff(eBait);
    const rEarly = eBait.athletesById.get('rock_9')!;
    const pBait = eBait.athletesById.get('paper_9')!;
    clearAwayOthers(eBait, [rEarly.id, pBait.id]);
    rEarly.x = -1.5;
    rEarly.z = 0;
    pBait.x = 1.5;
    pBait.z = 0;
    eBait.ball.x = 0;
    eBait.ball.z = 0;
    eBait.triggerAthleteAction(rEarly, 'brace', 1, 0, pBait.id);
    stepN(eBait, Math.ceil((TUNING.ROCK_WINDUP + TUNING.ROCK_ACTIVE) / DT) + 2);
    assert.equal(rEarly.actionPhase, 'recovery', 'Early Brace enters vulnerable recovery');
    eBait.triggerAthleteAction(pBait, 'standard_clash', -1, 0);
    stepN(eBait, Math.ceil(TUNING.STANDARD_WINDUP / DT) + 3);
    assert.ok(rEarly.knockdownTimer > 0.3, 'Paper baiting early Brace punishes recovering Rock');
    assert.equal(pBait.benchedTimer, 0);

    // Failure C: Paper flanks around Brace onto Rock's side -> Brace does NOT counter non-frontal attack!
    const eFlank = new MatchEngine({ humanFactions: ['rock', 'paper', 'scissors'] });
    skipKickoff(eFlank);
    const rF = eFlank.athletesById.get('rock_9')!;
    const pF = eFlank.athletesById.get('paper_9')!;
    clearAwayOthers(eFlank, [rF.id, pF.id]);
    rF.x = 0;
    rF.z = 0;
    pF.x = 0;
    pF.z = 2.4; // Rock's exposed flank!
    eFlank.ball.x = 0;
    eFlank.ball.z = 0;
    eFlank.triggerAthleteAction(rF, 'brace', 1, 0, pF.id); // Bracing +X, Paper hits from +Z
    eFlank.triggerAthleteAction(pF, 'paper_wrap', 0, -1, rF.id);
    stepN(eFlank, Math.ceil(TUNING.PAPER_PRESSURE_WINDUP / DT) + 3);
    assert.equal(pF.benchedTimer, 0, 'Flanking Paper avoids frontal Brace counter!');

    console.log('✓ 5. Rock -> Paper Brace: frontal reversal benches 10s; hold/early-bait/flank fail');
  }

  // 6. SKILL 5 — PAPER -> SCISSORS: FOLD & WRAP (Reversal: specific baited miss vs stopping short/un-baited)
  {
    const engine = new MatchEngine({ humanFactions: ['rock', 'paper', 'scissors'] });
    skipKickoff(engine);
    const paper = engine.athletesById.get('paper_9')!;
    const scissors = engine.athletesById.get('scissors_9')!;
    clearAwayOthers(engine, [paper.id, scissors.id]);

    paper.x = 0;
    paper.z = 0;
    scissors.x = -3.4;
    scissors.z = 0;
    engine.ball.carrierId = null;
    engine.ball.x = -1.8;
    engine.ball.z = 1.8;
    engine.managers.paper.selectedAthleteId = paper.id;

    // Paper starts charging while aimed at Scissors (locks Scissors -> fold_wrap!), then backsteps (+X) as Scissors swings!
    engine.step(DT, {
      paper: { ...createEmptyInput(), moveX: -1, moveZ: 0, action2Down: true },
    });
    assert.equal(engine.managers.paper.lockedTargetId, scissors.id);
    assert.equal(engine.managers.paper.lockedSkill, 'fold_wrap');

    engine.triggerAthleteAction(scissors, 'standard_clash', 1, 0);
    const swingActionId = scissors.actionId;
    stepN(engine, Math.ceil((TUNING.STANDARD_WINDUP + TUNING.STANDARD_ACTIVE) / DT) + 2, {
      paper: { ...createEmptyInput(), moveX: 1, moveZ: 0, action2Down: true },
    });
    assert.equal(scissors.actionPhase, 'recovery', 'Scissors whiffs into recovery');
    assert.equal(scissors.baitedByPaperId, paper.id, 'Scissors marked baited by Paper');
    assert.equal(scissors.baitedActionId, swingActionId, 'Bait must be tied strictly to that specific missed attack ID!');

    // Paper releases Fold & Wrap toward recovering Scissors!
    engine.consumeEvents();
    engine.step(DT, {
      paper: { ...createEmptyInput(), moveX: -1, moveZ: 0, action2Down: false },
    });
    assert.equal(paper.actionType, 'fold_wrap');
    stepN(engine, Math.ceil(TUNING.PAPER_WINDUP / DT) + 4);
    assert.ok(
      engine.consumeEvents().some((e) => e.kind === 'clash_reversal' && e.actionType === 'fold_wrap'),
      'Fold & Wrap reverses baited Scissors',
    );
    assert.ok(scissors.benchedTimer > 9.0, 'Fold & Wrap benches Scissors for 10s');

    // Failure: Scissors stops short and punishes early Fold & Wrap in recovery!
    const eEarly = new MatchEngine({ humanFactions: ['rock', 'paper', 'scissors'] });
    skipKickoff(eEarly);
    const pEarly = eEarly.athletesById.get('paper_9')!;
    const sStop = eEarly.athletesById.get('scissors_9')!;
    clearAwayOthers(eEarly, [pEarly.id, sStop.id]);
    pEarly.x = 4.6;
    pEarly.z = 0;
    sStop.x = -3.4;
    sStop.z = 0;
    eEarly.ball.x = 0;
    eEarly.ball.z = 0;
    eEarly.triggerAthleteAction(pEarly, 'fold_wrap', -1, 0, sStop.id);
    stepN(eEarly, Math.ceil((TUNING.PAPER_WINDUP + TUNING.PAPER_ACTIVE) / DT) + 2);
    assert.equal(pEarly.actionPhase, 'recovery', 'Early Fold & Wrap whiffs into recovery');
    stepN(eEarly, 6, { scissors: { ...createEmptyInput(), moveX: 1, moveZ: 0 } });
    eEarly.triggerAthleteAction(sStop, 'standard_clash', 1, 0);
    stepN(eEarly, Math.ceil(TUNING.STANDARD_WINDUP / DT) + 6);
    assert.ok(pEarly.knockdownTimer > 0.3, 'Stopping short lets Scissors punish early Fold & Wrap');
    assert.equal(sStop.benchedTimer, 0);

    console.log('✓ 6. Paper -> Scissors Fold & Wrap: specific-attack bait reversal benches 10s; early wrap punished');
  }

  // 7. SKILL 6 — SCISSORS -> ROCK: CROSS-CUT (Reversal: flank during committed/recovery vs Rock tracking & waiting)
  {
    // Success: Rock commits Brace (+X), Scissors locks Rock and Cross-Cuts from flank (+Z) -> benches Rock 10s!
    const engine = new MatchEngine({ humanFactions: ['rock', 'paper', 'scissors'] });
    skipKickoff(engine);
    const rock = engine.athletesById.get('rock_9')!;
    const scissors = engine.athletesById.get('scissors_9')!;
    clearAwayOthers(engine, [rock.id, scissors.id]);
    rock.x = 0;
    rock.z = 0;
    rock.facingX = 1;
    rock.facingZ = 0;
    scissors.x = 0.2;
    scissors.z = 3.2;
    engine.ball.x = 0;
    engine.ball.z = 0;
    engine.triggerAthleteAction(rock, 'standard_clash', 1, 0);
    engine.triggerAthleteAction(scissors, 'cross_cut', 0, -1, rock.id);
    stepN(engine, Math.ceil(TUNING.SCISSORS_WINDUP / DT) + 4);
    assert.ok(rock.benchedTimer > 9.0, 'Cross-Cut onto committed Rock flank benches Rock for 10s');

    // Failure: Rock denies the angle by tracking Scissors frontally and waiting to commit!
    const eTrack = new MatchEngine({ humanFactions: ['rock', 'paper', 'scissors'] });
    skipKickoff(eTrack);
    const r2 = eTrack.athletesById.get('rock_9')!;
    const s2 = eTrack.athletesById.get('scissors_9')!;
    clearAwayOthers(eTrack, [r2.id, s2.id]);
    r2.x = 0;
    r2.z = 0;
    r2.facingX = 0;
    r2.facingZ = 1; // Rock tracks directly toward Scissors and waits!
    s2.x = 0;
    s2.z = 3.2;
    eTrack.ball.x = 0;
    eTrack.ball.z = 0;
    eTrack.triggerAthleteAction(s2, 'cross_cut', 0, -1, r2.id);
    stepN(eTrack, Math.ceil((TUNING.SCISSORS_WINDUP + TUNING.SCISSORS_ACTIVE) / DT) + 2);
    assert.equal(r2.benchedTimer, 0, 'Tracking & waiting Rock denies Cross-Cut');
    assert.equal(r2.knockdownTimer, 0, 'Tracking & waiting Rock takes no hit from failed Cross-Cut');
    assert.equal(s2.actionPhase, 'recovery', 'Denied Cross-Cut puts Scissors into vulnerable recovery');

    // Rock punishes recovering Scissors!
    eTrack.triggerAthleteAction(r2, 'standard_clash', 0, 1);
    stepN(eTrack, Math.ceil(TUNING.STANDARD_WINDUP / DT) + 4);
    assert.ok(s2.knockdownTimer > 0.3, 'Rock punishes denied Cross-Cut during recovery');

    console.log('✓ 7. Scissors -> Rock Cross-Cut: flank reversal benches 10s; tracking & waiting Rock denies & punishes');
  }

  // 8. Three-Faction Scramble: Fixed Target Lock when 3rd crosses aim line, 3rd collects spill, Order Independence
  {
    const engine = new MatchEngine({ humanFactions: ['rock', 'paper', 'scissors'] });
    skipKickoff(engine);
    const rock = engine.athletesById.get('rock_9')!;
    const scissors = engine.athletesById.get('scissors_9')!;
    const paper = engine.athletesById.get('paper_9')!;
    clearAwayOthers(engine, [rock.id, scissors.id, paper.id]);

    rock.x = -5.5;
    rock.z = 0;
    scissors.x = 2.0;
    scissors.z = 0;
    paper.x = -1.5;
    paper.z = 5.5; // Starts out of aim cone
    engine.managers.rock.selectedAthleteId = rock.id;
    engine.managers.paper.selectedAthleteId = paper.id;
    engine.managers.scissors.selectedAthleteId = scissors.id;
    engine.ball.carrierId = scissors.id;
    engine.ball.x = scissors.x;
    engine.ball.z = scissors.z;

    // Tick 1: Rock starts charging aimed at Scissors (+X) -> locks Scissors -> Shoulder Drive!
    engine.step(DT, {
      rock: { ...createEmptyInput(), moveX: 1, moveZ: 0, action2Down: true },
    });
    assert.equal(engine.managers.rock.lockedTargetId, scissors.id, 'Rock locks Scissors at charge start');
    assert.equal(engine.managers.rock.lockedSkill, 'shoulder_drive');

    // Now Paper sprints DIRECTLY across Rock's aim line between Rock and Scissors while Rock continues holding!
    paper.x = -1.5;
    paper.z = 0.0;
    stepN(engine, Math.ceil(TUNING.SIGNATURE_HOLD_MIN / DT) + 2, {
      rock: { ...createEmptyInput(), moveX: 1, moveZ: 0, action2Down: true },
      paper: { ...createEmptyInput(), moveX: 0, moveZ: -1 },
    });
    assert.equal(
      engine.managers.rock.lockedTargetId,
      scissors.id,
      '3rd faction crossing aim line MUST NOT change locked target!',
    );
    assert.equal(
      engine.managers.rock.lockedSkill,
      'shoulder_drive',
      '3rd faction crossing aim line MUST NOT change locked skill!',
    );

    // Move Paper just to the side to scoop the spill; Scissors commits straight into Rock's Shoulder Drive!
    paper.x = 1.6;
    paper.z = 3.2;
    rock.x = -0.8;
    scissors.x = 2.0;
    engine.consumeEvents();
    engine.step(DT, {
      rock: { ...createEmptyInput(), moveX: 1, moveZ: 0, action2Down: false },
      scissors: { ...createEmptyInput(), moveX: -1, moveZ: 0 },
    });
    stepN(engine, Math.ceil((TUNING.SHOULDER_DRIVE_WINDUP + TUNING.SHOULDER_DRIVE_ACTIVE) / DT) + 1, {
      scissors: { ...createEmptyInput(), moveX: -1, moveZ: 0 },
    });
    assert.ok(
      engine.consumeEvents().some((e) => e.kind === 'clash_pressure' && e.actionType === 'shoulder_drive'),
      'Rock Shoulder Drive hits locked Scissors cleanly (not Paper)',
    );
    assert.notEqual(engine.ball.carrierId, scissors.id, 'Ball spills free from Scissors');

    // 3rd faction (Paper) immediately collects the single authoritative spilled ball!
    let paperCollected = engine.ball.carrierId === paper.id;
    for (let i = 0; i < 45 && !paperCollected; i++) {
      const dx = engine.ball.x - paper.x;
      const dz = engine.ball.z - paper.z;
      const d = Math.hypot(dx, dz) || 1;
      engine.step(DT, { paper: { ...createEmptyInput(), moveX: dx / d, moveZ: dz / d } });
      if (engine.ball.carrierId === paper.id) {
        paperCollected = true;
        break;
      }
    }
    assert.equal(paperCollected, true, '3rd faction (Paper) must collect spilled ball cleanly');

    // Order Independence Test: Run identical 3-faction scramble in forward vs reversed `engine.athletes` order!
    const runOrdered = (reverseAthletes: boolean) => {
      const e = new MatchEngine({ humanFactions: ['rock', 'paper', 'scissors'] });
      skipKickoff(e);
      if (reverseAthletes) e.athletes.reverse();
      const r = e.athletesById.get('rock_9')!;
      const p = e.athletesById.get('paper_9')!;
      const s = e.athletesById.get('scissors_9')!;
      clearAwayOthers(e, [r.id, p.id, s.id]);
      r.x = -1.2;
      r.z = 0;
      s.x = 1.2;
      s.z = 0;
      p.x = 0;
      p.z = 2.2;
      e.ball.carrierId = s.id;
      e.ball.x = s.x;
      e.ball.z = s.z;
      e.triggerAthleteAction(r, 'standard_clash', 1, 0);
      e.triggerAthleteAction(s, 'standard_clash', -1, 0);
      e.triggerAthleteAction(p, 'standard_clash', 0, -1);
      stepN(e, Math.ceil(TUNING.STANDARD_WINDUP / DT) + 3);
      return {
        rockBenched: r.benchedTimer > 0,
        scissorsBenched: s.benchedTimer > 0,
        paperBenched: p.benchedTimer > 0,
        rockDown: r.knockdownTimer > 0,
        scissorsDown: s.knockdownTimer > 0,
        paperDown: p.knockdownTimer > 0,
        carrier: e.ball.carrierId,
      };
    };
    const fwd = runOrdered(false);
    const rev = runOrdered(true);
    assert.deepEqual(fwd, rev, 'Clash resolution must be strictly independent of athlete array order!');

    console.log('✓ 8. Three-Faction Scramble: fixed target lock, 3rd faction collects spill, order-independent resolution');
  }

  // 9. Charge Cancellation (No Target / Target Lost / Gain Ball) & Switch Cancels Charge While Preserving Recovery
  {
    // No target cancel cue
    const eNoTarget = new MatchEngine({ humanFactions: ['rock', 'paper', 'scissors'] });
    skipKickoff(eNoTarget);
    const r = eNoTarget.athletesById.get('rock_9')!;
    clearAwayOthers(eNoTarget, [r.id]);
    r.x = 0;
    r.z = 0;
    eNoTarget.managers.rock.selectedAthleteId = r.id;
    eNoTarget.ball.carrierId = null;
    eNoTarget.ball.x = 0;
    eNoTarget.ball.z = 4.5;
    eNoTarget.consumeEvents();
    chargeUntilReady(eNoTarget, 'rock', 1, 0);
    assert.equal(eNoTarget.managers.rock.chargeCancelled, true, 'Holding without eligible target cancels charge');
    assert.ok(
      eNoTarget.consumeEvents().some((e) => e.kind === 'sig_cancel'),
      'No-target cancel must emit sig_cancel cue',
    );

    // Target lost mid-charge cancel cue
    const eLost = new MatchEngine({ humanFactions: ['rock', 'paper', 'scissors'] });
    skipKickoff(eLost);
    const rL = eLost.athletesById.get('rock_9')!;
    const sL = eLost.athletesById.get('scissors_9')!;
    clearAwayOthers(eLost, [rL.id, sL.id]);
    rL.x = -3;
    rL.z = 0;
    sL.x = 3;
    sL.z = 0;
    eLost.managers.rock.selectedAthleteId = rL.id;
    eLost.ball.x = 0;
    eLost.ball.z = 0;
    eLost.step(DT, { rock: { ...createEmptyInput(), moveX: 1, moveZ: 0, action2Down: true } });
    assert.equal(eLost.managers.rock.lockedTargetId, sL.id);
    // Target gets benched mid-charge!
    sL.benchedTimer = 10;
    eLost.consumeEvents();
    eLost.step(DT, { rock: { ...createEmptyInput(), moveX: 1, moveZ: 0, action2Down: true } });
    assert.equal(eLost.managers.rock.chargeCancelled, true, 'Unavailable target mid-charge cancels signature');
    assert.ok(eLost.consumeEvents().some((e) => e.kind === 'sig_cancel'), 'Target lost emits sig_cancel');

    // Switch cancels charge AND preserves recovery on previously controlled athlete!
    const eSw = new MatchEngine({ humanFactions: ['rock', 'paper', 'scissors'] });
    skipKickoff(eSw);
    const rA = eSw.athletesById.get('rock_9')!;
    const rB = eSw.athletesById.get('rock_10')!;
    const sT = eSw.athletesById.get('scissors_9')!;
    clearAwayOthers(eSw, [rA.id, rB.id, sT.id]);
    rA.x = -3;
    rA.z = 0;
    rB.x = -1;
    rB.z = 2;
    sT.x = 3;
    sT.z = 0;
    eSw.managers.rock.selectedAthleteId = rA.id;
    eSw.ball.x = 0;
    eSw.ball.z = 0;

    // Start charge on rA, then press Q to switch -> charge cancelled cleanly!
    eSw.step(DT, { rock: { ...createEmptyInput(), moveX: 1, moveZ: 0, action2Down: true } });
    assert.equal(eSw.managers.rock.lockedTargetId, sT.id);
    eSw.step(DT, { rock: { ...createEmptyInput(), action2Down: true, switchPressed: true } });
    assert.equal(eSw.managers.rock.selectedAthleteId, rB.id, 'Switched to rB');
    assert.equal(eSw.managers.rock.lockedTargetId, null, 'Switch cancels active charge');
    assert.equal(rA.chargingHoldSec, 0, 'Old athlete charge cleared on switch');

    // Now trigger Shoulder Drive on rB until recovery, switch back to rA -> rB MUST stay in recovery!
    eSw.triggerAthleteAction(rB, 'shoulder_drive', 1, 0, sT.id);
    stepN(eSw, Math.ceil((TUNING.SHOULDER_DRIVE_WINDUP + TUNING.SHOULDER_DRIVE_ACTIVE) / DT) + 1);
    assert.equal(rB.actionPhase, 'recovery', 'rB is in recovery');
    eSw.step(DT, { rock: { ...createEmptyInput(), switchPressed: true } });
    assert.notEqual(eSw.managers.rock.selectedAthleteId, rB.id, 'Switched off recovering rB');
    assert.equal(rB.actionPhase, 'recovery', 'Switching away MUST preserve recovery on rB!');

    // Gaining ball cancels charge
    const eBall = new MatchEngine({ humanFactions: ['rock', 'paper', 'scissors'] });
    skipKickoff(eBall);
    const rBall = eBall.athletesById.get('rock_9')!;
    const sBall = eBall.athletesById.get('scissors_9')!;
    clearAwayOthers(eBall, [rBall.id, sBall.id]);
    rBall.x = -2;
    rBall.z = 0;
    sBall.x = 4;
    sBall.z = 0;
    eBall.managers.rock.selectedAthleteId = rBall.id;
    eBall.ball.x = 0.2;
    eBall.ball.z = 0;
    eBall.step(DT, { rock: { ...createEmptyInput(), moveX: 1, moveZ: 0, action2Down: true } });
    assert.equal(eBall.managers.rock.lockedTargetId, sBall.id);
    // Run onto ball while still holding K
    stepN(eBall, 20, { rock: { ...createEmptyInput(), moveX: 1, moveZ: 0, action2Down: true } });
    assert.equal(eBall.ball.carrierId, rBall.id, 'Rock gained ball');
    assert.equal(eBall.managers.rock.lockedTargetId, null, 'Gaining ball cancels active charge');

    console.log('✓ 9. Charge Cancellation & Recovery Preservation: no-target, lost-target, gain-ball, switch preserves recovery');
  }

  // 10. Classic Frontal Cycle, Bench Cap 2, GK Immunity, Unanswered Disadvantaged Hit, Mutual Contact Separation
  {
    const matchups: Array<[FactionId, FactionId]> = [
      ['rock', 'scissors'],
      ['scissors', 'paper'],
      ['paper', 'rock'],
    ];
    for (const [wF, lF] of matchups) {
      const e = new MatchEngine({ humanFactions: ['rock', 'paper', 'scissors'] });
      skipKickoff(e);
      const w = e.athletesById.get(`${wF}_9`)!;
      const l = e.athletesById.get(`${lF}_9`)!;
      clearAwayOthers(e, [w.id, l.id]);
      w.x = -1.3;
      w.z = 0;
      l.x = 1.3;
      l.z = 0;
      e.ball.x = 0;
      e.ball.z = 0;
      e.triggerAthleteAction(w, 'standard_clash', 1, 0);
      e.triggerAthleteAction(l, 'standard_clash', -1, 0);
      stepN(e, Math.ceil(TUNING.STANDARD_WINDUP / DT) + 3);
      assert.ok(l.benchedTimer > 9.0, `Classic frontal RPS: ${wF} beats ${lF} -> 10s bench`);
      assert.equal(w.benchedTimer, 0);
    }

    // Unanswered standard hit by DISADVANTAGED faction knocks down rival & spills ball!
    for (const [underdog, favored] of [
      ['scissors', 'rock'],
      ['paper', 'scissors'],
      ['rock', 'paper'],
    ] as Array<[FactionId, FactionId]>) {
      const e = new MatchEngine({ humanFactions: ['rock', 'paper', 'scissors'] });
      skipKickoff(e);
      const u = e.athletesById.get(`${underdog}_9`)!;
      const f = e.athletesById.get(`${favored}_9`)!;
      clearAwayOthers(e, [u.id, f.id]);
      u.x = -1.4;
      u.z = 0;
      f.x = 1.4;
      f.z = 0;
      e.ball.carrierId = f.id;
      e.ball.x = f.x;
      e.ball.z = f.z;
      e.triggerAthleteAction(u, 'standard_clash', 1, 0);
      stepN(e, Math.ceil(TUNING.STANDARD_WINDUP / DT) + 3);
      assert.ok(
        f.knockdownTimer > 0.4,
        `Unanswered standard hit by disadvantaged ${underdog} must knock down ${favored}`,
      );
      assert.equal(e.ball.carrierId, null, 'Unanswered hit spills ball');
      assert.equal(f.benchedTimer, 0, 'Unanswered standard hit knocks down (does not bench)');
    }

    // Non-frontal / mutual contact separation fallback (neither valid skill nor even frontal RPS!)
    const eSep = new MatchEngine({ humanFactions: ['rock', 'paper', 'scissors'] });
    skipKickoff(eSep);
    const r = eSep.athletesById.get('rock_9')!;
    const s = eSep.athletesById.get('scissors_9')!;
    clearAwayOthers(eSep, [r.id, s.id]);
    r.x = 0;
    r.z = 0;
    s.x = 1.6;
    s.z = 1.4;
    eSep.ball.carrierId = s.id;
    eSep.ball.x = s.x;
    eSep.ball.z = s.z;
    // Perpendicular standard clashes (exact 90° crossing -> opposeDot = 0 > -0.35!)
    eSep.triggerAthleteAction(r, 'standard_clash', 1, 0);
    eSep.triggerAthleteAction(s, 'standard_clash', 0, -1);
    eSep.consumeEvents();
    stepN(eSep, Math.ceil(TUNING.STANDARD_WINDUP / DT) + 3);
    assert.ok(
      eSep.consumeEvents().some((ev) => ev.kind === 'clash_trade'),
      'Non-frontal mutual standard hits fall back to separation & ball spill',
    );
    assert.equal(r.benchedTimer, 0);
    assert.equal(s.benchedTimer, 0);
    assert.equal(eSep.ball.carrierId, null, 'Mutual contact separation spills carried ball');

    // Bench cap 2 & GK crease protection
    const eCap = new MatchEngine({ humanFactions: ['rock', 'paper', 'scissors'] });
    skipKickoff(eCap);
    eCap.athletesById.get('scissors_1')!.benchedTimer = 10;
    eCap.athletesById.get('scissors_2')!.benchedTimer = 10;
    eCap.benchCounts.scissors = 2;
    const rc = eCap.athletesById.get('rock_9')!;
    const sc = eCap.athletesById.get('scissors_3')!;
    clearAwayOthers(eCap, [rc.id, sc.id]);
    rc.x = -1.3;
    rc.z = 0;
    sc.x = 1.3;
    sc.z = 0;
    eCap.ball.x = 0;
    eCap.ball.z = 0;
    eCap.triggerAthleteAction(rc, 'standard_clash', 1, 0);
    eCap.triggerAthleteAction(sc, 'standard_clash', -1, 0);
    stepN(eCap, Math.ceil(TUNING.STANDARD_WINDUP / DT) + 3);
    assert.equal(sc.benchedTimer, 0, 'Bench cap of 2 respected');
    assert.ok(sc.knockdownTimer > 0.4, 'Capped hit knocks down instead');

    const eGk = new MatchEngine({ humanFactions: ['rock', 'paper', 'scissors'] });
    skipKickoff(eGk);
    const gk = eGk.athletesById.get('scissors_0')!;
    const ra = eGk.athletesById.get('rock_9')!;
    clearAwayOthers(eGk, [gk.id, ra.id]);
    const gCenter = getGoalCenter('scissors');
    const gEdge = getGoalEdge('scissors');
    gk.x = gCenter.x - gEdge.outNormalX * 2.5;
    gk.z = gCenter.z - gEdge.outNormalZ * 2.5;
    ra.x = gk.x - gEdge.outNormalX * 2.4;
    ra.z = gk.z - gEdge.outNormalZ * 2.4;
    eGk.ball.x = gk.x;
    eGk.ball.z = gk.z;
    eGk.triggerAthleteAction(ra, 'standard_clash', gEdge.outNormalX, gEdge.outNormalZ);
    eGk.triggerAthleteAction(gk, 'standard_clash', -gEdge.outNormalX, -gEdge.outNormalZ);
    stepN(eGk, Math.ceil(TUNING.STANDARD_WINDUP / DT) + 3);
    assert.equal(gk.benchedTimer, 0, 'Goalkeeper inside goal crease protected from benching');

    console.log('✓ 10. Classic Frontal Cycle, Unanswered Disadvantaged Hits, Mutual Separation, Cap 2 & GK Immunity');
  }

  // 11. Rematch Reset & "Welcome to the Tesseract" Announcement
  {
    const engine = new MatchEngine({ humanFactions: ['rock'] });
    skipKickoff(engine);
    engine.scores.rock = 2;
    engine.scores.paper = 1;
    engine.clockSec = 10;
    engine.athletesById.get('scissors_1')!.benchedTimer = 8;
    engine.resetMatch(['rock']);
    const evs = engine.consumeEvents();
    assert.deepEqual(engine.scores, { rock: 0, paper: 0, scissors: 0 });
    assert.equal(engine.clockSec, TUNING.MATCH_DURATION_SEC);
    assert.equal(engine.athletesById.get('scissors_1')!.benchedTimer, 0);
    assert.ok(
      evs.some((e) => e.kind === 'announcement' && e.label === 'Welcome to the Tesseract'),
      'Rematch replays Welcome to the Tesseract announcement',
    );
    console.log('✓ 11. Rematch Reset & Welcome to the Tesseract Announcement');
  }

  console.log('\nALL 11 RPS WARS: TESSERACT SIX-MATCHUP-SKILL SCENARIO GROUPS PASSED!');
}

runAllChecks();
