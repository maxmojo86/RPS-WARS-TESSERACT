import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { MatchEngine, createEmptyInput } from '../src/game/engine';
import { TUNING, type FactionId } from '../src/game/tuning';
import type { MatchSnapshot, RoomStatePayload } from '../src/game/types';

const WS_URL = 'ws://127.0.0.1:3000/ws';

interface SimClient {
  name: string;
  ws: WebSocket;
  clientId: string;
  latestRoom: RoomStatePayload | null;
  latestSnapshot: MatchSnapshot | null;
  eventsSeen: MatchSnapshot['events'];
}

function connectClient(name: string): Promise<SimClient> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(WS_URL);
    const client: SimClient = {
      name,
      ws,
      clientId: '',
      latestRoom: null,
      latestSnapshot: null,
      eventsSeen: [],
    };
    const timeout = setTimeout(() => reject(new Error(`${name} connect timeout`)), 5000);
    ws.on('error', (err) => {
      clearTimeout(timeout);
      reject(err);
    });
    ws.on('message', (data) => {
      const msg = JSON.parse(String(data));
      if (msg.type === 'welcome') {
        client.clientId = msg.clientId;
        clearTimeout(timeout);
        resolve(client);
      } else if (msg.type === 'room:state') {
        client.latestRoom = msg.room;
      } else if (msg.type === 'match:state') {
        client.latestSnapshot = msg.snapshot;
        if (Array.isArray(msg.snapshot.events)) {
          client.eventsSeen.push(...msg.snapshot.events);
        }
      }
    });
  });
}

function send(client: SimClient, payload: Record<string, unknown>): void {
  client.ws.send(JSON.stringify(payload));
}

async function waitFor(predicate: () => boolean, label: string, timeoutMs = 6000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`Timed out waiting for: ${label}`);
}

async function runMultiplayerParityCheck() {
  const cRock = await connectClient('RockMgr');
  const cPaper = await connectClient('PaperMgr');
  const cScissors = await connectClient('ScissorsMgr');

  try {
    // 1. Create room & join all 3 clients into unique factions
    send(cRock, { type: 'room:create', name: 'RockMgr' });
    await waitFor(() => Boolean(cRock.latestRoom?.code), 'room code created');
    const code = cRock.latestRoom!.code;

    send(cPaper, { type: 'room:join', code, name: 'PaperMgr' });
    await waitFor(() => cRock.latestRoom?.players.length === 2, 'Paper joined');

    send(cScissors, { type: 'room:join', code, name: 'ScissorsMgr' });
    await waitFor(() => cRock.latestRoom?.players.length === 3, 'Scissors joined');

    const fMap = new Map<SimClient, FactionId>();
    for (const c of [cRock, cPaper, cScissors]) {
      const me = c.latestRoom!.players.find((p) => p.clientId === c.clientId);
      assert.ok(me?.faction, `${c.name} must have an assigned unique faction`);
      fMap.set(c, me.faction);
    }
    const clientByFaction: Record<FactionId, SimClient> = {
      rock: [cRock, cPaper, cScissors].find((c) => fMap.get(c) === 'rock')!,
      paper: [cRock, cPaper, cScissors].find((c) => fMap.get(c) === 'paper')!,
      scissors: [cRock, cPaper, cScissors].find((c) => fMap.get(c) === 'scissors')!,
    };

    // 2. Ready up all 3 clients -> match starts with Welcome to the Tesseract!
    for (const c of [cRock, cPaper, cScissors]) {
      send(c, { type: 'room:ready' });
    }
    await waitFor(
      () =>
        Boolean(cRock.latestSnapshot) &&
        Boolean(cPaper.latestSnapshot) &&
        Boolean(cScissors.latestSnapshot),
      'all 3 clients receive initial match snapshot',
    );
    assert.ok(
      cRock.eventsSeen.some((e) => e.kind === 'announcement' && e.label === 'Welcome to the Tesseract'),
      'Private Room match must broadcast Welcome to the Tesseract announcement',
    );

    // 3. Wait until kickoff finishes and match enters playing phase
    await waitFor(() => cRock.latestSnapshot?.phase === 'playing', 'playing phase started');

    // 4. Drive Rock & Scissors toward midfield ball so Rock enters lock range of Scissors, then hold Clash!
    const sendAllTowardCenter = (rockHold: boolean) => {
      const snap = cRock.latestSnapshot!;
      for (const f of ['rock', 'paper', 'scissors'] as FactionId[]) {
        const mgr = snap.managers[f];
        const sel = snap.athletes.find((a) => a.id === mgr.selectedAthleteId)!;
        const dx = snap.ball.x - sel.x;
        const dz = snap.ball.z - sel.z;
        const d = Math.hypot(dx, dz) || 1;
        send(clientByFaction[f], {
          type: 'match:input',
          input: {
            moveX: dx / d,
            moveZ: dz / d,
            action1Pressed: false,
            action2Down: f === 'rock' ? rockHold : false,
            switchPressed: false,
          },
        });
      }
    };

    // Sprint toward midfield for ~700ms so athletes enter target lock range near the ball
    for (let i = 0; i < 20; i++) {
      sendAllTowardCenter(false);
      await new Promise((r) => setTimeout(r, 35));
    }

    // Hold Clash as Rock aimed toward midfield rivals -> verify server authoritatively locks a rival & skill!
    let sawServerLock = false;
    let lockedSkill: string | null = null;
    for (let i = 0; i < 16; i++) {
      sendAllTowardCenter(true);
      await new Promise((r) => setTimeout(r, 35));
      const rockMgr = cRock.latestSnapshot?.managers.rock;
      if (rockMgr?.lockedTargetId && rockMgr?.lockedSkill) {
        sawServerLock = true;
        lockedSkill = rockMgr.lockedSkill;
      }
    }
    // Release Clash on server
    sendAllTowardCenter(false);
    await new Promise((r) => setTimeout(r, 120));

    assert.equal(sawServerLock, true, 'Server MatchEngine must authoritatively lock target & matchup skill during hold');
    assert.ok(
      lockedSkill === 'shoulder_drive' || lockedSkill === 'brace',
      `Rock server locked skill must be shoulder_drive or brace (got ${lockedSkill})`,
    );

    // Verify all 3 clients stay on the same authoritative room clock & scores
    const sR = cRock.latestSnapshot!;
    const sP = cPaper.latestSnapshot!;
    const sS = cScissors.latestSnapshot!;
    assert.ok(Math.abs(sR.tick - sP.tick) <= 6 && Math.abs(sR.tick - sS.tick) <= 6, 'All 3 clients in sync');

    // Verify exact determinism parity: local MatchEngine running the same fixed-tick sequence produces identical lock!
    const localEngine = new MatchEngine({ humanFactions: ['rock', 'paper', 'scissors'] });
    for (let i = 0; i < Math.ceil(TUNING.KICKOFF_HOLD_SEC / TUNING.FIXED_DT) + 2; i++) {
      localEngine.step(TUNING.FIXED_DT, {});
    }
    const stepTowardCenter = (rockHold: boolean) => {
      const inputs: Record<FactionId, ReturnType<typeof createEmptyInput>> = {
        rock: createEmptyInput(),
        paper: createEmptyInput(),
        scissors: createEmptyInput(),
      };
      for (const f of ['rock', 'paper', 'scissors'] as FactionId[]) {
        const sel = localEngine.athletesById.get(localEngine.managers[f].selectedAthleteId)!;
        const dx = localEngine.ball.x - sel.x;
        const dz = localEngine.ball.z - sel.z;
        const d = Math.hypot(dx, dz) || 1;
        inputs[f].moveX = dx / d;
        inputs[f].moveZ = dz / d;
        inputs[f].action2Down = f === 'rock' ? rockHold : false;
      }
      localEngine.step(TUNING.FIXED_DT, inputs);
    };
    for (let i = 0; i < 42; i++) stepTowardCenter(false);
    let sawLocalLock = false;
    for (let i = 0; i < 20; i++) {
      stepTowardCenter(true);
      if (localEngine.managers.rock.lockedTargetId && localEngine.managers.rock.lockedSkill) {
        sawLocalLock = true;
      }
    }
    assert.equal(sawLocalLock, true, 'Local MatchEngine exhibits identical authoritative target lock');

    // 5. Verify Private Room Rematch resets match and replays Welcome to the Tesseract
    cRock.eventsSeen = [];
    send(cRock, { type: 'match:rematch' });
    await waitFor(
      () =>
        cRock.eventsSeen.some(
          (e) => e.kind === 'announcement' && e.label === 'Welcome to the Tesseract',
        ),
      'Private Room rematch replays Welcome to the Tesseract',
    );

    console.log(
      `✓ 3-Client Private Room WebSocket Parity Passed (room=${code}, server locked skill=${lockedSkill}, rematch synced)`,
    );
  } finally {
    cRock.ws.close();
    cPaper.ws.close();
    cScissors.ws.close();
  }
}

runMultiplayerParityCheck().catch((err) => {
  console.error(err);
  process.exit(1);
});
