import assert from 'node:assert/strict';
import { MatchEngine, createEmptyInput } from '../src/game/engine';
import { getGoalCenter, getGoalEdge, HEX_EDGES } from '../src/game/hexPitch';
import { TUNING, type FactionId } from '../src/game/tuning';

const DT = TUNING.FIXED_DT;

function stepN(engine: MatchEngine, n: number, inputs: Partial<Record<FactionId, ReturnType<typeof createEmptyInput>>> = {}) {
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
    }
  }
}

function runAllChecks() {
  // 1. Switch athletes, complete a pass (with auto-switch), bank off wall, score into EITHER rival goal
  {
    const engine = new MatchEngine({ humanFactions: ['rock', 'paper', 'scissors'] });
    skipKickoff(engine);

    const initialSel = engine.managers.rock.selectedAthleteId;
    engine.step(DT, {
      rock: { ...createEmptyInput(), switchPressed: true },
    });
    const afterSwitch = engine.managers.rock.selectedAthleteId;
    assert.notEqual(afterSwitch, initialSel, 'Q switch should switch to another outfielder');

    // Setup clean pass from rock_9 to rock_10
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

    engine.step(DT, {
      rock: { ...createEmptyInput(), moveX: 1, moveZ: 0, action1Pressed: true },
    });
    assert.equal(engine.ball.carrierId, null, 'Pass should release ball');

    let received = false;
    for (let i = 0; i < 60; i++) {
      engine.step(DT, {});
      if (engine.ball.carrierId === receiver.id) {
        received = true;
        break;
      }
    }
    assert.equal(received, true, 'Teammate should receive completed pass');
    assert.equal(
      engine.managers.rock.selectedAthleteId,
      receiver.id,
      'Control must automatically switch to pass receiver',
    );

    // Bank off rebound wall (Edge 3 = bottom wall, z = +apothem)
    const bottomWall = HEX_EDGES[3];
    engine.ball.carrierId = null;
    engine.ball.x = 0;
    engine.ball.z = bottomWall.midZ - 3.5;
    engine.ball.vx = 10;
    engine.ball.vz = 26;
    engine.ball.y = TUNING.BALL_RADIUS;
    engine.consumeEvents();
    stepN(engine, 20);
    const wallEvents = engine.consumeEvents().filter((e) => e.kind === 'wall_bank');
    assert.ok(wallEvents.length >= 1, 'Ball should bank off low rebound wall');
    assert.ok(engine.ball.vz < 0, 'Ball velocity should reflect inward after wall bank');

    // Score into EITHER rival goal (Scissors goal AND Paper goal) as Rock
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
        rock: {
          ...createEmptyInput(),
          moveX: edge.outNormalX,
          moveZ: edge.outNormalZ,
          action2Down: true,
        },
      });
      stepN(e2, 45);
      assert.equal(
        e2.scores.rock,
        1,
        `Rock should be able to score into rival ${rival} goal`,
      );
      assert.equal(e2.lastGoalConceder, rival);
    }
    console.log('✓ Scenario 1 passed: Switch, Pass + Auto-Switch, Wall Bank, Score on Either Rival Goal');
  }

  // 2. Classic RPS Frontal Clashes (all 3 cycles) + Benching (10s, cap 2) + GK Crease Protection
  {
    const matchups: Array<[FactionId, FactionId]> = [
      ['rock', 'scissors'],
      ['scissors', 'paper'],
      ['paper', 'rock'],
    ];

    for (const [winnerF, loserF] of matchups) {
      const engine = new MatchEngine({ humanFactions: ['rock', 'paper', 'scissors'] });
      skipKickoff(engine);
      const w = engine.athletesById.get(`${winnerF}_9`)!;
      const l = engine.athletesById.get(`${loserF}_9`)!;
      clearAwayOthers(engine, [w.id, l.id]);

      w.x = -1.3;
      w.z = 0;
      l.x = 1.3;
      l.z = 0;
      engine.ball.carrierId = null;
      engine.ball.x = 0;
      engine.ball.z = 0;

      // Trigger simultaneous standard clashes in the exact same tick!
      engine.triggerAthleteAction(w, 'standard_clash', 1, 0);
      engine.triggerAthleteAction(l, 'standard_clash', -1, 0);

      stepN(engine, Math.ceil(TUNING.STANDARD_WINDUP / DT) + 3);
      assert.ok(
        l.benchedTimer > 9.0,
        `${winnerF} should beat ${loserF} in even frontal clash and bench loser for 10s (got ${l.benchedTimer})`,
      );
      assert.equal(w.benchedTimer, 0, `${winnerF} should not be benched`);
      assert.equal(w.knockdownTimer, 0, `${winnerF} should stay upright`);
    }

    // Verify bench cap of 2 outfielders per team & GK bench immunity inside crease
    const engine = new MatchEngine({ humanFactions: ['rock', 'paper', 'scissors'] });
    skipKickoff(engine);
    // Bench 2 Scissors outfielders first
    engine.athletesById.get('scissors_1')!.benchedTimer = 10;
    engine.athletesById.get('scissors_2')!.benchedTimer = 10;
    engine.benchCounts.scissors = 2;

    const r = engine.athletesById.get('rock_9')!;
    const s3 = engine.athletesById.get('scissors_3')!;
    clearAwayOthers(engine, [r.id, s3.id]);
    r.x = -1.3;
    r.z = 0;
    s3.x = 1.3;
    s3.z = 0;
    engine.ball.x = 0;
    engine.ball.z = 0;
    engine.triggerAthleteAction(r, 'standard_clash', 1, 0);
    engine.triggerAthleteAction(s3, 'standard_clash', -1, 0);
    stepN(engine, Math.ceil(TUNING.STANDARD_WINDUP / DT) + 3);
    assert.equal(s3.benchedTimer, 0, '3rd outfielder must NOT be benched once 2-outfielder cap reached');
    assert.ok(s3.knockdownTimer > 0.5, 'Capped clash hit should produce brief knockdown instead');

    // GK inside crease immunity
    const eGk = new MatchEngine({ humanFactions: ['rock', 'paper', 'scissors'] });
    skipKickoff(eGk);
    const gk = eGk.athletesById.get('scissors_0')!;
    const rockAtt = eGk.athletesById.get('rock_9')!;
    clearAwayOthers(eGk, [gk.id, rockAtt.id]);
    const gCenter = getGoalCenter('scissors');
    const gEdge = getGoalEdge('scissors');
    gk.x = gCenter.x - gEdge.outNormalX * 2.5;
    gk.z = gCenter.z - gEdge.outNormalZ * 2.5;
    rockAtt.x = gk.x - gEdge.outNormalX * 2.4;
    rockAtt.z = gk.z - gEdge.outNormalZ * 2.4;
    eGk.ball.x = gk.x;
    eGk.ball.z = gk.z;
    eGk.triggerAthleteAction(rockAtt, 'standard_clash', gEdge.outNormalX, gEdge.outNormalZ);
    eGk.triggerAthleteAction(gk, 'standard_clash', -gEdge.outNormalX, -gEdge.outNormalZ);
    stepN(eGk, Math.ceil(TUNING.STANDARD_WINDUP / DT) + 3);
    assert.equal(gk.benchedTimer, 0, 'Goalkeeper inside goal crease must be protected from benching');

    console.log('✓ Scenario 2 passed: All 3 RPS Outcomes, 10s Bench, 2-Outfielder Cap, GK Crease Protection');
  }

  // 3. Scissors beats Rock with timed side Cross-Cut; fails if Rock tracks and faces Scissors
  {
    const engine = new MatchEngine({ humanFactions: ['rock', 'paper', 'scissors'] });
    skipKickoff(engine);
    const rock = engine.athletesById.get('rock_9')!;
    const scissors = engine.athletesById.get('scissors_9')!;
    clearAwayOthers(engine, [rock.id, scissors.id]);

    // Rock commits forward (+X), Scissors approaches from Rock's flank (+Z) cutting inward!
    rock.x = 0;
    rock.z = 0;
    rock.facingX = 1;
    rock.facingZ = 0;
    scissors.x = 0.2;
    scissors.z = 3.2;
    engine.ball.x = 0;
    engine.ball.z = 0;

    engine.triggerAthleteAction(rock, 'sig_rock', 1, 0); // Rock braces forward (+X)
    engine.triggerAthleteAction(scissors, 'sig_scissors', 0, -1); // Scissors cuts into Rock's side!
    stepN(engine, Math.ceil(TUNING.SCISSORS_WINDUP / DT) + 4);
    assert.ok(rock.benchedTimer > 9.0, 'Scissors Cross-Cut from flank should beat Rock Brace and bench Rock!');

    // Failure case: Rock tracks and turns to face Scissors frontally -> Rock Brace beats Scissors!
    const eFail = new MatchEngine({ humanFactions: ['rock', 'paper', 'scissors'] });
    skipKickoff(eFail);
    const r2 = eFail.athletesById.get('rock_9')!;
    const s2 = eFail.athletesById.get('scissors_9')!;
    clearAwayOthers(eFail, [r2.id, s2.id]);
    r2.x = 0;
    r2.z = 0;
    s2.x = 0;
    s2.z = 3.2;
    eFail.ball.x = 0;
    eFail.ball.z = 0;
    eFail.triggerAthleteAction(r2, 'sig_rock', 0, 1); // Rock turned directly toward Scissors!
    eFail.triggerAthleteAction(s2, 'sig_scissors', 0, -1);
    stepN(eFail, Math.ceil(TUNING.SCISSORS_WINDUP / DT) + 4);
    assert.ok(s2.benchedTimer > 9.0, 'Rock tracking & facing Scissors frontally should deny flank and counter!');
    assert.equal(r2.benchedTimer, 0);
    console.log('✓ Scenario 3 passed: Scissors Cross-Cut beats Rock from flank, fails if defender tracks frontally');
  }

  // 4. Rock beats Paper with timed frontal Brace; fails on early release or while merely holding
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
    engine.ball.x = 0;
    engine.ball.z = 0;

    engine.triggerAthleteAction(rock, 'sig_rock', 1, 0);
    engine.triggerAthleteAction(paper, 'standard_clash', -1, 0);
    stepN(engine, Math.ceil(TUNING.STANDARD_WINDUP / DT) + 3);
    assert.ok(paper.benchedTimer > 9.0, 'Rock timed frontal Brace should beat Paper and bench Paper!');
    assert.equal(rock.benchedTimer, 0);

    // Failure case 1: Merely holding K provides ZERO protection!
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
    // Rock holds K without releasing!
    stepN(eHold, Math.ceil(TUNING.STANDARD_WINDUP / DT) + 4, {
      rock: { ...createEmptyInput(), moveX: 0, moveZ: 0, action2Down: true },
    });
    assert.ok(rHold.knockdownTimer > 0.3, 'Merely holding K must NOT protect Rock from incoming clash');

    // Failure case 2: Early release puts Rock into recovery vulnerable to Paper!
    const eEarly = new MatchEngine({ humanFactions: ['rock', 'paper', 'scissors'] });
    skipKickoff(eEarly);
    const rEarly = eEarly.athletesById.get('rock_9')!;
    const pWait = eEarly.athletesById.get('paper_9')!;
    clearAwayOthers(eEarly, [rEarly.id, pWait.id]);
    rEarly.x = -1.5;
    rEarly.z = 0;
    pWait.x = 1.5;
    pWait.z = 0;
    eEarly.ball.x = 0;
    eEarly.ball.z = 0;
    eEarly.triggerAthleteAction(rEarly, 'sig_rock', 1, 0);
    // Wait until Rock's active window expires into recovery
    stepN(eEarly, Math.ceil((TUNING.ROCK_WINDUP + TUNING.ROCK_ACTIVE) / DT) + 2);
    assert.equal(rEarly.actionPhase, 'recovery', 'Rock early Brace should enter vulnerable recovery');
    eEarly.triggerAthleteAction(pWait, 'standard_clash', -1, 0);
    stepN(eEarly, Math.ceil(TUNING.STANDARD_WINDUP / DT) + 3);
    assert.ok(rEarly.knockdownTimer > 0.3, 'Paper waiting out early Brace should punish recovering Rock');
    console.log('✓ Scenario 4 passed: Rock frontal Brace beats Paper; holding/early release fails');
  }

  // 5. Paper beats Scissors by baiting a miss and wrapping during recovery; early wrap fails against waiting Scissors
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
    engine.ball.x = -1.5;
    engine.ball.z = 0;
    engine.managers.paper.selectedAthleteId = paper.id;

    // Scissors swings while Paper holds K and steps back (+X) to evade!
    engine.triggerAthleteAction(scissors, 'standard_clash', 1, 0);
    stepN(engine, Math.ceil((TUNING.STANDARD_WINDUP + TUNING.STANDARD_ACTIVE) / DT) + 2, {
      paper: { ...createEmptyInput(), moveX: 1, moveZ: 0, action2Down: true },
    });
    assert.equal(scissors.actionPhase, 'recovery', 'Scissors should whiff into recovery');
    assert.equal(scissors.baitedByPaperId, paper.id, 'Missed Scissors near evading Paper should be marked baited');

    // Now Paper releases K aimed toward recovering Scissors -> Fold & Wrap!
    engine.step(DT, {
      paper: { ...createEmptyInput(), moveX: -1, moveZ: 0, action2Down: false },
    });
    stepN(engine, Math.ceil(TUNING.PAPER_WINDUP / DT) + 4);
    assert.ok(
      scissors.benchedTimer > 9.0,
      'Paper Fold & Wrap hitting baited recovering Scissors should beat Scissors and bench for 10s!',
    );

    // Failure case A: Paper wraps early and misses against a waiting Scissors -> Scissors punishes during recovery!
    const eEarly = new MatchEngine({ humanFactions: ['rock', 'paper', 'scissors'] });
    skipKickoff(eEarly);
    const pEarly = eEarly.athletesById.get('paper_9')!;
    const sWait = eEarly.athletesById.get('scissors_9')!;
    clearAwayOthers(eEarly, [pEarly.id, sWait.id]);
    pEarly.x = 4.6;
    pEarly.z = 0;
    sWait.x = -3.4;
    sWait.z = 0;
    eEarly.ball.x = 0;
    eEarly.ball.z = 0;
    // Paper throws early Wrap from out of range while Scissors waits
    eEarly.triggerAthleteAction(pEarly, 'sig_paper', -1, 0);
    stepN(eEarly, Math.ceil((TUNING.PAPER_WINDUP + TUNING.PAPER_ACTIVE) / DT) + 2);
    assert.equal(pEarly.actionPhase, 'recovery', 'Early missed Paper wrap must enter visible recovery');
    // Waiting Scissors closes the step and strikes recovering Paper!
    stepN(eEarly, 6, {
      scissors: { ...createEmptyInput(), moveX: 1, moveZ: 0 },
    });
    eEarly.triggerAthleteAction(sWait, 'standard_clash', 1, 0);
    stepN(eEarly, Math.ceil(TUNING.STANDARD_WINDUP / DT) + 6);
    assert.ok(pEarly.knockdownTimer > 0.3, 'Waiting Scissors should punish Paper during early wrap recovery');

    // Failure case B: Un-baited Paper wrap head-on at standard clash distance loses to Scissors!
    const eHeadOn = new MatchEngine({ humanFactions: ['rock', 'paper', 'scissors'] });
    skipKickoff(eHeadOn);
    const pRaw = eHeadOn.athletesById.get('paper_9')!;
    const sRaw = eHeadOn.athletesById.get('scissors_9')!;
    clearAwayOthers(eHeadOn, [pRaw.id, sRaw.id]);
    pRaw.x = 1.4;
    pRaw.z = 0;
    sRaw.x = -1.4;
    sRaw.z = 0;
    eHeadOn.ball.x = 0;
    eHeadOn.ball.z = 0;
    eHeadOn.triggerAthleteAction(pRaw, 'sig_paper', -1, 0);
    eHeadOn.triggerAthleteAction(sRaw, 'standard_clash', 1, 0);
    stepN(eHeadOn, Math.ceil(TUNING.PAPER_WINDUP / DT) + 4);
    assert.ok(
      pRaw.benchedTimer > 9.0 || pRaw.knockdownTimer > 0.3,
      'Un-baited raw Paper wrap head-on must not beat Scissors',
    );
    console.log('✓ Scenario 5 passed: Paper Fold & Wrap beats baited Scissors, early/un-baited wrap fails');
  }

  // 6. Third faction collects ball spilled by other two and counterattacks immediately
  {
    const engine = new MatchEngine({ humanFactions: ['rock', 'paper', 'scissors'] });
    skipKickoff(engine);
    const rock = engine.athletesById.get('rock_9')!;
    const scissors = engine.athletesById.get('scissors_9')!;
    const paper = engine.athletesById.get('paper_9')!;
    clearAwayOthers(engine, [rock.id, scissors.id, paper.id]);

    rock.x = -1.2;
    rock.z = 0;
    scissors.x = 1.2;
    scissors.z = 0;
    engine.ball.carrierId = scissors.id;
    engine.ball.x = 1.2;
    engine.ball.z = 0;

    // Paper lurks nearby perpendicular to clash
    paper.x = 1.2;
    paper.z = 3.4;
    engine.managers.paper.selectedAthleteId = paper.id;

    engine.triggerAthleteAction(rock, 'standard_clash', 1, 0);
    engine.triggerAthleteAction(scissors, 'standard_clash', -1, 0);
    stepN(engine, Math.ceil(TUNING.STANDARD_WINDUP / DT) + 2);
    assert.equal(engine.ball.carrierId, null, 'Ball must spill free from clash');

    // Paper runs onto spilled ball immediately
    let paperPickedUp = false;
    for (let i = 0; i < 45; i++) {
      const dx = engine.ball.x - paper.x;
      const dz = engine.ball.z - paper.z;
      const d = Math.hypot(dx, dz) || 1;
      engine.step(DT, {
        paper: { ...createEmptyInput(), moveX: dx / d, moveZ: dz / d },
      });
      if (engine.ball.carrierId === paper.id) {
        paperPickedUp = true;
        break;
      }
    }
    assert.equal(paperPickedUp, true, 'Third faction (Paper) must collect spilled ball immediately');
    console.log('✓ Scenario 6 passed: Third faction scoops spilled ball and counterattacks');
  }

  // 7. Rematch resets score, ball, clock, bench timers, and replays "Welcome to the Tesseract"
  {
    const engine = new MatchEngine({ humanFactions: ['rock'] });
    skipKickoff(engine);
    engine.scores.rock = 3;
    engine.scores.paper = 2;
    engine.clockSec = 12;
    engine.athletesById.get('scissors_1')!.benchedTimer = 8;
    engine.ball.x = 15;
    engine.ball.z = -12;

    engine.resetMatch(['rock']);
    const events = engine.consumeEvents();
    assert.deepEqual(engine.scores, { rock: 0, paper: 0, scissors: 0 });
    assert.equal(engine.clockSec, TUNING.MATCH_DURATION_SEC);
    assert.equal(engine.ball.x, 0);
    assert.equal(engine.ball.z, 0);
    assert.equal(engine.athletesById.get('scissors_1')!.benchedTimer, 0);
    assert.ok(
      events.some((e) => e.kind === 'announcement' && e.label === 'Welcome to the Tesseract'),
      'Rematch must replay Welcome to the Tesseract announcement',
    );
    console.log('✓ Scenario 7 passed: Rematch resets scores, ball, clock, bench timers & Welcome announcement');
  }

  console.log('\nALL RPS WARS: TESSERACT COMPETITIVE SCENARIOS VERIFIED!');
}

runAllChecks();
