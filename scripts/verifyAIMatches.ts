import assert from 'node:assert/strict';
import { MatchEngine, createEmptyInput } from '../src/game/engine';
import { getGoalCenter, getGoalEdge } from '../src/game/hexPitch';
import { FACTIONS, TUNING, type FactionId, type MatchupSkillType } from '../src/game/tuning';

const DT = TUNING.FIXED_DT;

const ALL_SKILLS: readonly MatchupSkillType[] = [
  'shoulder_drive',
  'paper_wrap',
  'cut_lane',
  'brace',
  'fold_wrap',
  'cross_cut',
];

interface SkillStats {
  attempts: number;
  successes: number;
}

interface MatchDiagnostics {
  label: string;
  liveTicks: number;
  looseTicks: number;
  loosePct: number;
  longestLooseSec: number;
  passesAttempted: number;
  passesCompleted: number;
  shotsTotal: number;
  shotsOnTarget: number;
  shotsByFaction: Record<FactionId, number>;
  goalsTotal: number;
  goalsByFaction: Record<FactionId, number>;
  skills: Record<MatchupSkillType, SkillStats>;
}

function isShotRayOnTarget(
  shooterFaction: FactionId,
  bx: number,
  bz: number,
  vx: number,
  vz: number,
): boolean {
  const speed = Math.hypot(vx, vz);
  if (speed < 1) return false;
  const dx = vx / speed;
  const dz = vz / speed;

  for (const goalFaction of FACTIONS) {
    if (goalFaction === shooterFaction) continue;
    const edge = getGoalEdge(goalFaction);
    const dotOut = dx * edge.outNormalX + dz * edge.outNormalZ;
    if (dotOut <= 0.08) continue;
    const curProj = bx * edge.outNormalX + bz * edge.outNormalZ;
    const dist = (TUNING.HEX_APOTHEM - curProj) / dotOut;
    if (dist <= 0 || dist > 65) continue;
    const hitX = bx + dx * dist;
    const hitZ = bz + dz * dist;
    const lat = (hitX - edge.midX) * edge.tangentX + (hitZ - edge.midZ) * edge.tangentZ;
    if (Math.abs(lat) <= TUNING.GOAL_HALF_WIDTH) {
      return true;
    }
  }
  return false;
}

function runHeadlessMatch(
  label: string,
  humanFactions: FactionId[],
  seed: number,
): MatchDiagnostics {
  const engine = new MatchEngine({ humanFactions, seed });

  let liveTicks = 0;
  let looseTicks = 0;
  let curLooseTicks = 0;
  let maxLooseTicks = 0;

  let passesAttempted = 0;
  let passesCompleted = 0;
  let activePassOriginFaction: FactionId | null = null;
  let activePassOriginAthleteId: string | null = null;

  let shotsTotal = 0;
  let shotsOnTarget = 0;
  const shotsByFaction: Record<FactionId, number> = { rock: 0, paper: 0, scissors: 0 };

  const skills: Record<MatchupSkillType, SkillStats> = {
    shoulder_drive: { attempts: 0, successes: 0 },
    paper_wrap: { attempts: 0, successes: 0 },
    cut_lane: { attempts: 0, successes: 0 },
    brace: { attempts: 0, successes: 0 },
    fold_wrap: { attempts: 0, successes: 0 },
    cross_cut: { attempts: 0, successes: 0 },
  };

  const idleHumanInputs: Partial<Record<FactionId, ReturnType<typeof createEmptyInput>>> = {};
  for (const hf of humanFactions) {
    idleHumanInputs[hf] = createEmptyInput();
  }

  let safety = 0;
  while (engine.phase !== 'finished' && safety < 25000) {
    safety++;
    engine.step(DT, idleHumanInputs);

    const events = engine.consumeEvents();
    for (const ev of events) {
      if (ev.kind === 'pass' && ev.faction) {
        passesAttempted++;
        activePassOriginFaction = ev.faction;
        activePassOriginAthleteId = engine.ball.livePassOriginAthleteId;
      } else if (ev.kind === 'shot' && ev.faction) {
        shotsTotal++;
        shotsByFaction[ev.faction]++;
        if (isShotRayOnTarget(ev.faction, engine.ball.x, engine.ball.z, engine.ball.vx, engine.ball.vz)) {
          shotsOnTarget++;
        }
        activePassOriginFaction = null;
        activePassOriginAthleteId = null;
      } else if (ev.kind === 'sig_trigger' && ev.actionType && ev.actionType in skills) {
        skills[ev.actionType as MatchupSkillType].attempts++;
      } else if (
        (ev.kind === 'clash_pressure' || ev.kind === 'clash_reversal' || ev.kind === 'clash_intercept') &&
        ev.actionType &&
        ev.actionType in skills
      ) {
        skills[ev.actionType as MatchupSkillType].successes++;
      }
    }

    // Track pass completion
    if (activePassOriginFaction !== null) {
      if (engine.ball.carrierId !== null) {
        const carrier = engine.athletesById.get(engine.ball.carrierId);
        if (
          carrier &&
          carrier.faction === activePassOriginFaction &&
          carrier.id !== activePassOriginAthleteId
        ) {
          passesCompleted++;
        }
        activePassOriginFaction = null;
        activePassOriginAthleteId = null;
      } else if (!engine.ball.isGroundPass) {
        activePassOriginFaction = null;
        activePassOriginAthleteId = null;
      }
    }

    if (engine.phase === 'playing') {
      liveTicks++;
      if (engine.ball.carrierId === null) {
        looseTicks++;
        curLooseTicks++;
        if (curLooseTicks > maxLooseTicks) maxLooseTicks = curLooseTicks;
      } else {
        curLooseTicks = 0;
      }
    } else {
      curLooseTicks = 0;
    }
  }

  assert.equal(engine.phase, 'finished', `${label} must finish 3-minute round`);

  return {
    label,
    liveTicks,
    looseTicks,
    loosePct: liveTicks > 0 ? (looseTicks / liveTicks) * 100 : 0,
    longestLooseSec: maxLooseTicks * DT,
    passesAttempted,
    passesCompleted,
    shotsTotal,
    shotsOnTarget,
    shotsByFaction,
    goalsTotal: engine.scores.rock + engine.scores.paper + engine.scores.scissors,
    goalsByFaction: { ...engine.scores },
    skills,
  };
}

function printMatchReport(r: MatchDiagnostics) {
  const sigTotalAtt = ALL_SKILLS.reduce((s, k) => s + r.skills[k].attempts, 0);
  const sigTotalSuc = ALL_SKILLS.reduce((s, k) => s + r.skills[k].successes, 0);
  const skillSummary = ALL_SKILLS.map(
    (k) => `${k}:${r.skills[k].successes}/${r.skills[k].attempts}`,
  ).join(', ');
  console.log(`\n[${r.label}]`);
  console.log(
    `  Loose Ball: ${r.loosePct.toFixed(1)}% (longest stretch: ${r.longestLooseSec.toFixed(2)}s)`,
  );
  console.log(
    `  Passes: ${r.passesCompleted}/${r.passesAttempted} completed | Shots: ${r.shotsTotal} (${r.shotsOnTarget} on target) [R:${r.shotsByFaction.rock} P:${r.shotsByFaction.paper} S:${r.shotsByFaction.scissors}]`,
  );
  console.log(
    `  Goals: ${r.goalsTotal} [R:${r.goalsByFaction.rock} P:${r.goalsByFaction.paper} S:${r.goalsByFaction.scissors}]`,
  );
  console.log(`  Skills (${sigTotalSuc}/${sigTotalAtt}): ${skillSummary}`);
}

function skipKickoff(engine: MatchEngine) {
  for (let i = 0; i < Math.ceil(TUNING.KICKOFF_HOLD_SEC / DT) + 2; i++) {
    engine.step(DT, {});
  }
}

function clearAwayOthers(engine: MatchEngine, keepIds: string[]) {
  const keep = new Set(keepIds);
  for (const a of engine.athletes) {
    if (!keep.has(a.id)) {
      a.x = -26;
      a.z = -26;
      a.vx = 0;
      a.vz = 0;
      a.actionType = 'none';
      a.actionPhase = 'none';
    }
  }
}

function runSpecificPlayVerifications() {
  console.log('\n--- Running Specific AI Play Verifications ---');

  // Play A: Bot goes for a reachable loose ball even when a rival is closer to the bot than the ball is!
  {
    const engine = new MatchEngine({ humanFactions: ['paper', 'scissors'], seed: 1337 });
    skipKickoff(engine);
    const rock = engine.athletesById.get('rock_9')!;
    const rival = engine.athletesById.get('paper_9')!;
    clearAwayOthers(engine, [rock.id, rival.id]);

    rock.x = 0;
    rock.z = 0;
    rival.x = -3.0; // Rival is only 3 units away (left)
    rival.z = 0;
    engine.ball.carrierId = null;
    engine.ball.x = 7.5; // Loose ball is 7.5 units away (right)
    engine.ball.z = 0;
    engine.ball.vx = 0;
    engine.ball.vz = 0;
    engine.managers.rock.selectedAthleteId = rock.id;
    engine.managers.rock.aiChaserId = rock.id;
    engine.managers.rock.aiChaserCommitTimer = 1.0;

    for (let i = 0; i < 40; i++) {
      engine.step(DT, {
        paper: createEmptyInput(),
        scissors: createEmptyInput(),
      });
    }
    assert.ok(
      rock.x > 4.0,
      `Bot must sprint right toward reachable loose ball (x=7.5), not left toward closer rival (x=-3.0); got rock.x=${rock.x.toFixed(2)}`,
    );
    console.log(`✓ Play A passed: Bot chased reachable loose ball (x=${rock.x.toFixed(2)}) over closer rival`);
  }

  // Play B: Bot rejects a pass with a rival blocking the lane, and can shoot at EITHER rival goal when lane opens!
  {
    const engine = new MatchEngine({ humanFactions: ['paper', 'scissors'], seed: 1337 });
    skipKickoff(engine);
    const carrier = engine.athletesById.get('rock_9')!;
    const mate = engine.athletesById.get('rock_10')!;
    const blocker = engine.athletesById.get('paper_9')!;
    clearAwayOthers(engine, [carrier.id, mate.id, blocker.id]);

    carrier.x = -4;
    carrier.z = 0;
    mate.x = 8;
    mate.z = 0;
    blocker.x = 2; // Directly in the passing lane between (-4,0) and (8,0)!
    blocker.z = 0.2;
    engine.ball.carrierId = carrier.id;
    engine.ball.x = carrier.x + 1.2;
    engine.ball.z = carrier.z;

    const blockedPassEval = engine.evaluatePassCandidates(carrier);
    assert.equal(
      blockedPassEval,
      null,
      'Bot must reject pass when rival blocks the passing lane',
    );

    // Move blocker far away -> pass becomes valid!
    blocker.x = 2;
    blocker.z = 14;
    const openPassEval = engine.evaluatePassCandidates(carrier);
    assert.ok(
      openPassEval !== null && openPassEval.targetMate.id === mate.id,
      'Bot recognizes open pass once lane clears',
    );

    // Verify bot shoots at EITHER rival goal (Scissors AND Paper) when lane opens!
    for (const targetGoal of ['scissors', 'paper'] as FactionId[]) {
      const eShot = new MatchEngine({ humanFactions: ['paper', 'scissors'], seed: 1337 });
      skipKickoff(eShot);
      const shooter = eShot.athletesById.get('rock_9')!;
      clearAwayOthers(eShot, [shooter.id]);
      const g = getGoalCenter(targetGoal);
      const edge = getGoalEdge(targetGoal);
      shooter.x = g.x - edge.outNormalX * 15;
      shooter.z = g.z - edge.outNormalZ * 15;
      eShot.managers.rock.selectedAthleteId = shooter.id;
      eShot.managers.rock.aiPossessionAge = 0.5;
      eShot.managers.rock.aiDecisionTimer = 0;
      eShot.ball.carrierId = shooter.id;
      eShot.ball.x = shooter.x;
      eShot.ball.z = shooter.z;

      eShot.consumeEvents();
      let shotFired = false;
      for (let i = 0; i < 20; i++) {
        eShot.step(DT, { paper: createEmptyInput(), scissors: createEmptyInput() });
        const evs = eShot.consumeEvents();
        if (evs.some((ev) => ev.kind === 'shot' && ev.faction === 'rock')) {
          shotFired = true;
          assert.equal(
            isShotRayOnTarget('rock', eShot.ball.x, eShot.ball.z, eShot.ball.vx, eShot.ball.vz),
            true,
            `Shot at ${targetGoal} goal must be on target`,
          );
          break;
        }
      }
      assert.equal(shotFired, true, `Bot must shoot when lane opens toward ${targetGoal} goal`);
    }
    console.log('✓ Play B passed: Bot rejects blocked pass lane & shoots on target at either rival goal');
  }

  // Play C: Planned standard clash stays a 1-tick tap; cancelled Cut the Lane produces NO dash or recovery!
  {
    const engine = new MatchEngine({ humanFactions: ['paper', 'scissors'], seed: 1337 });
    skipKickoff(engine);
    const rock = engine.athletesById.get('rock_9')!;
    const scissors = engine.athletesById.get('scissors_9')!;
    clearAwayOthers(engine, [rock.id, scissors.id]);
    rock.x = -1.8;
    rock.z = 0;
    scissors.x = 1.6;
    scissors.z = 0;
    engine.ball.carrierId = scissors.id;
    engine.ball.x = scissors.x;
    engine.ball.z = scissors.z;
    engine.managers.rock.selectedAthleteId = rock.id;
    engine.managers.rock.aiChaserId = rock.id;
    engine.managers.rock.aiSignatureCooldown = 5.0; // force standard clash path
    engine.managers.rock.aiPokeCooldown = 5.0;
    engine.managers.rock.aiPendingClashDelay = 0.01;

    let sawTapTrigger = false;
    for (let i = 0; i < 15; i++) {
      engine.step(DT, { paper: createEmptyInput(), scissors: createEmptyInput() });
      if (rock.actionType === 'standard_clash') {
        sawTapTrigger = true;
        break;
      }
      assert.notEqual(
        rock.actionType,
        'shoulder_drive',
        'Planned standard clash tap must NOT morph into a signature skill!',
      );
    }
    assert.equal(sawTapTrigger, true, 'Planned standard clash must execute as standard_clash on next tick');

    // Now test Cancelled Cut the Lane -> produces ZERO dash and ZERO recovery!
    const eCut = new MatchEngine({ humanFactions: ['rock', 'paper'], seed: 1337 });
    skipKickoff(eCut);
    const sc = eCut.athletesById.get('scissors_9')!;
    const pa = eCut.athletesById.get('paper_9')!;
    const paMate = eCut.athletesById.get('paper_10')!;
    clearAwayOthers(eCut, [sc.id, pa.id, paMate.id]);
    pa.x = -5;
    pa.z = 0;
    paMate.x = 7;
    paMate.z = 0;
    sc.x = 1;
    sc.z = 4.2;
    eCut.ball.carrierId = pa.id;
    eCut.ball.x = pa.x;
    eCut.ball.z = pa.z;
    eCut.managers.scissors.selectedAthleteId = sc.id;
    eCut.managers.scissors.aiChaserId = sc.id;
    eCut.managers.scissors.aiSignatureCooldown = 0;
    eCut.managers.scissors.aiPendingClashDelay = 0.01;

    let sawCutCharge = false;
    let sawCleanCancel = false;
    for (let i = 0; i < Math.ceil((TUNING.AI_CUT_LANE_HOLD_MAX + 0.5) / DT); i++) {
      // Paper fakes (holds ball, never passes!)
      eCut.step(DT, { rock: createEmptyInput(), paper: createEmptyInput() });
      if (eCut.managers.scissors.lockedSkill === 'cut_lane') {
        sawCutCharge = true;
      }
      assert.notEqual(
        sc.actionType,
        'cut_lane',
        'Cancelled Cut the Lane timeout MUST NOT fire cut_lane dash!',
      );
      if (sawCutCharge && eCut.managers.scissors.lockedSkill === null && eCut.managers.scissors.aiIntent === 'none') {
        assert.equal(sc.actionType, 'none', 'Cancelled Cut the Lane produces no action');
        assert.equal(sc.actionPhase, 'none', 'Cancelled Cut the Lane produces no recovery');
        sawCleanCancel = true;
        break;
      }
    }
    assert.equal(sawCutCharge, true, 'Scissors bot should charge Cut the Lane on Paper passing threat');
    assert.equal(sawCleanCancel, true, 'Timed-out Cut the Lane must cancel cleanly with zero dash/recovery');
    console.log('✓ Play C passed: Planned standard clash stays a tap; cancelled Cut the Lane produces no dash/recovery');
  }

  // Play D: Bot wins a loose-ball scramble, finds an open teammate, and creates a shot WITHOUT any signature skill!
  {
    const engine = new MatchEngine({ humanFactions: ['paper', 'scissors'], seed: 1337 });
    skipKickoff(engine);
    const rockWinner = engine.athletesById.get('rock_8')!;
    const rockShooter = engine.athletesById.get('rock_9')!;
    const paperContester = engine.athletesById.get('paper_9')!;
    clearAwayOthers(engine, [rockWinner.id, rockShooter.id, paperContester.id]);

    // Loose ball scramble near midfield; rockShooter is open near Scissors goal (top, z=-32.9)
    const scissorsGoal = getGoalCenter('scissors');
    rockWinner.x = -3.0;
    rockWinner.z = 2.0;
    paperContester.x = -8.0; // Pressures rockWinner shortly after rockWinner scoops loose ball!
    paperContester.z = 2.0;
    rockShooter.x = scissorsGoal.x + 2.0;
    rockShooter.z = scissorsGoal.z + 15.0; // Wide open shooting lane!
    engine.ball.carrierId = null;
    engine.ball.x = -0.8;
    engine.ball.z = 2.0;
    engine.managers.rock.selectedAthleteId = rockWinner.id;
    engine.managers.rock.aiChaserId = rockWinner.id;
    engine.managers.rock.aiSignatureCooldown = 99; // Disable signatures to prove play works without skills!

    let rockWonBall = false;
    let rockPassed = false;
    let rockShot = false;
    let sigFired = false;

    for (let i = 0; i < 180; i++) {
      // Paper rushes rockWinner to create pressure
      const pdx = rockWinner.x - paperContester.x;
      const pdz = rockWinner.z - paperContester.z;
      const pd = Math.hypot(pdx, pdz) || 1;
      engine.step(DT, {
        paper: { ...createEmptyInput(), moveX: pdx / pd, moveZ: pdz / pd },
        scissors: createEmptyInput(),
      });
      if (engine.ball.carrierId === rockWinner.id) rockWonBall = true;
      for (const ev of engine.consumeEvents()) {
        if (ev.kind === 'sig_trigger' && ev.faction === 'rock') sigFired = true;
        if (ev.kind === 'pass' && ev.faction === 'rock') rockPassed = true;
        if (ev.kind === 'shot' && ev.faction === 'rock') rockShot = true;
      }
      if (rockShot) break;
    }

    assert.equal(sigFired, false, 'Must not require any signature skill');
    assert.equal(rockWonBall, true, 'Bot must win loose ball cleanly');
    assert.equal(rockPassed, true, 'Bot must find open teammate with a pass');
    assert.equal(rockShot, true, 'Receiving teammate must create a shot cleanly');
    console.log('✓ Play D passed: Bot won scramble, passed to open teammate, and created a shot with zero signatures');
  }
}

function main() {
  console.log('=== RPS WARS: TESSERACT — HEADLESS AI MATCH DIAGNOSTICS ===');

  const botRuns: MatchDiagnostics[] = [
    runHeadlessMatch('Bot-Only (Default Seed 1337)', [], 1337),
    runHeadlessMatch('Bot-Only (Alt Seed 2025)', [], 2025),
    runHeadlessMatch('Bot-Only (Alt Seed 9001)', [], 9001),
  ];

  const idleHumanRuns: MatchDiagnostics[] = [
    runHeadlessMatch('Idle-Human Quick Play (Human: Rock, Seed 1337)', ['rock'], 1337),
    runHeadlessMatch('Idle-Human Quick Play (Human: Paper, Seed 1337)', ['paper'], 1337),
    runHeadlessMatch('Idle-Human Quick Play (Human: Scissors, Seed 1337)', ['scissors'], 1337),
  ];

  for (const r of [...botRuns, ...idleHumanRuns]) {
    printMatchReport(r);
  }

  // Assert clear improvements over baseline (88% loose, 0 shots) across all runs
  for (const r of botRuns) {
    assert.ok(r.loosePct < 60, `${r.label}: loose-ball % should drop dramatically from 88% (got ${r.loosePct.toFixed(1)}%)`);
    assert.ok(r.shotsTotal >= 8, `${r.label}: expected strong shot creation (got ${r.shotsTotal})`);
    const factionsWithShots = FACTIONS.filter((f) => r.shotsByFaction[f] > 0).length;
    assert.ok(factionsWithShots >= 2, `${r.label}: shots should spread across factions`);
  }

  // Verify bots create chances against each other while human stands still!
  for (const r of idleHumanRuns) {
    assert.ok(
      r.shotsTotal >= 6,
      `${r.label}: bots must create chances while human stands still (got ${r.shotsTotal} shots)`,
    );
  }

  runSpecificPlayVerifications();
  console.log('\nALL HEADLESS AI DIAGNOSTICS & SPECIFIC PLAY VERIFICATIONS PASSED!');
}

main();
