import express from 'express';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket, WebSocketServer } from 'ws';
import { MatchEngine, createEmptyInput } from './src/game/engine';
import { FACTIONS, TUNING, type FactionId } from './src/game/tuning';
import type { ManagerInput, RoomPlayerInfo, RoomStatePayload } from './src/game/types';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const IS_PROD = process.env.NODE_ENV === 'production';

interface ConnectedClient {
  id: string;
  ws: WebSocket;
  name: string;
  roomCode: string | null;
}

interface PrivateRoom {
  code: string;
  hostClientId: string;
  players: Map<string, RoomPlayerInfo>;
  inputs: Record<FactionId, ManagerInput>;
  edgeInputs: Record<FactionId, { action1: boolean; sw: boolean }>;
  engine: MatchEngine | null;
  started: boolean;
  lastBroadcastTick: number;
}

const clients = new Map<string, ConnectedClient>();
const rooms = new Map<string, PrivateRoom>();
let clientCounter = 1;

function generateRoomCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 4; i++) {
    code += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  return rooms.has(code) ? generateRoomCode() : code;
}

function sendJson(ws: WebSocket, payload: unknown): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function broadcastRoomState(room: PrivateRoom): void {
  const payload: RoomStatePayload = {
    code: room.code,
    hostClientId: room.hostClientId,
    started: room.started,
    players: Array.from(room.players.values()),
  };
  for (const playerId of room.players.keys()) {
    const c = clients.get(playerId);
    if (c) sendJson(c.ws, { type: 'room:state', room: payload });
  }
}

function removeClientFromRoom(client: ConnectedClient): void {
  if (!client.roomCode) return;
  const room = rooms.get(client.roomCode);
  client.roomCode = null;
  if (!room) return;

  room.players.delete(client.id);
  if (room.players.size === 0) {
    rooms.delete(room.code);
    return;
  }

  if (room.hostClientId === client.id) {
    const nextHost = room.players.keys().next().value;
    if (nextHost) room.hostClientId = nextHost;
  }

  // If a match was running and someone left, let remaining factions stay playable with AI filling vacated seat
  if (room.started && room.engine) {
    const remainingHumanFactions: FactionId[] = [];
    for (const p of room.players.values()) {
      if (p.faction) remainingHumanFactions.push(p.faction);
    }
    room.engine.setHumanFactions(remainingHumanFactions);
  }

  broadcastRoomState(room);
}

function maybeStartRoomMatch(room: PrivateRoom): void {
  if (room.started) return;
  if (room.players.size !== 3) return;

  const picked = new Set<FactionId>();
  for (const p of room.players.values()) {
    if (!p.ready || !p.faction) return;
    picked.add(p.faction);
  }
  if (picked.size !== 3) return;

  room.started = true;
  room.engine = new MatchEngine({ humanFactions: ['rock', 'paper', 'scissors'] });
  room.lastBroadcastTick = -1;
  broadcastRoomState(room);

  const initialSnap = room.engine.getSnapshot(true);
  for (const pid of room.players.keys()) {
    const c = clients.get(pid);
    if (c) sendJson(c.ws, { type: 'match:state', snapshot: initialSnap });
  }
}

function handleMessage(client: ConnectedClient, raw: string): void {
  let msg: Record<string, unknown>;
  try {
    msg = JSON.parse(raw);
  } catch {
    return;
  }

  const type = String(msg.type || '');

  if (type === 'room:create') {
    removeClientFromRoom(client);
    const name = String(msg.name || `Manager ${client.id.slice(-2)}`).slice(0, 18);
    client.name = name;
    const code = generateRoomCode();
    const room: PrivateRoom = {
      code,
      hostClientId: client.id,
      players: new Map([
        [
          client.id,
          { clientId: client.id, name, faction: 'rock', ready: false },
        ],
      ]),
      inputs: {
        rock: createEmptyInput(),
        paper: createEmptyInput(),
        scissors: createEmptyInput(),
      },
      edgeInputs: {
        rock: { action1: false, sw: false },
        paper: { action1: false, sw: false },
        scissors: { action1: false, sw: false },
      },
      engine: null,
      started: false,
      lastBroadcastTick: 0,
    };
    rooms.set(code, room);
    client.roomCode = code;
    broadcastRoomState(room);
    return;
  }

  if (type === 'room:join') {
    removeClientFromRoom(client);
    const code = String(msg.code || '').trim().toUpperCase();
    const room = rooms.get(code);
    if (!room) {
      sendJson(client.ws, { type: 'error', message: `Room ${code} was not found.` });
      return;
    }
    if (room.started) {
      sendJson(client.ws, { type: 'error', message: `Room ${code} is already in match.` });
      return;
    }
    if (room.players.size >= 3) {
      sendJson(client.ws, { type: 'error', message: `Room ${code} is full (3/3).` });
      return;
    }

    const name = String(msg.name || `Manager ${client.id.slice(-2)}`).slice(0, 18);
    client.name = name;
    const taken = new Set(Array.from(room.players.values()).map((p) => p.faction));
    const openFaction = FACTIONS.find((f) => !taken.has(f)) ?? null;

    room.players.set(client.id, {
      clientId: client.id,
      name,
      faction: openFaction,
      ready: false,
    });
    client.roomCode = code;
    broadcastRoomState(room);
    return;
  }

  if (type === 'room:leave') {
    removeClientFromRoom(client);
    return;
  }

  if (!client.roomCode) return;
  const room = rooms.get(client.roomCode);
  if (!room) return;
  const player = room.players.get(client.id);
  if (!player) return;

  if (type === 'room:pick_faction') {
    if (room.started) return;
    const desired = String(msg.faction || '') as FactionId;
    if (!FACTIONS.includes(desired)) return;

    for (const [pid, other] of room.players.entries()) {
      if (pid !== client.id && other.faction === desired) {
        sendJson(client.ws, {
          type: 'error',
          message: `${desired.toUpperCase()} is already claimed by ${other.name}.`,
        });
        return;
      }
    }
    player.faction = desired;
    player.ready = false;
    broadcastRoomState(room);
    return;
  }

  if (type === 'room:ready') {
    if (room.started) return;
    if (!player.faction) {
      sendJson(client.ws, { type: 'error', message: 'Choose a unique faction before readying up.' });
      return;
    }
    player.ready = !player.ready;
    broadcastRoomState(room);
    maybeStartRoomMatch(room);
    return;
  }

  if (type === 'match:input') {
    if (!room.started || !player.faction) return;
    const rawInp = msg.input as Partial<ManagerInput> | undefined;
    if (!rawInp) return;

    const f = player.faction;
    const moveX = Math.max(-1, Math.min(1, Number(rawInp.moveX) || 0));
    const moveZ = Math.max(-1, Math.min(1, Number(rawInp.moveZ) || 0));
    room.inputs[f].moveX = moveX;
    room.inputs[f].moveZ = moveZ;
    room.inputs[f].action2Down = Boolean(rawInp.action2Down);

    // Latch edge-triggered presses until consumed by next server sim tick
    if (rawInp.action1Pressed) room.edgeInputs[f].action1 = true;
    if (rawInp.switchPressed) room.edgeInputs[f].sw = true;
    return;
  }

  if (type === 'match:rematch') {
    if (!room.started || !room.engine) return;
    const humanFactions: FactionId[] = [];
    for (const p of room.players.values()) {
      if (p.faction) humanFactions.push(p.faction);
    }
    room.engine.resetMatch(humanFactions);
    const snap = room.engine.getSnapshot(true);
    for (const pid of room.players.keys()) {
      const c = clients.get(pid);
      if (c) sendJson(c.ws, { type: 'match:state', snapshot: snap });
    }
  }
}

// Authoritative 60Hz simulation loop for all active Private Rooms
setInterval(() => {
  for (const room of rooms.values()) {
    if (!room.started || !room.engine) continue;

    const tickInputs: Record<FactionId, ManagerInput> = {
      rock: {
        ...room.inputs.rock,
        action1Pressed: room.edgeInputs.rock.action1,
        switchPressed: room.edgeInputs.rock.sw,
      },
      paper: {
        ...room.inputs.paper,
        action1Pressed: room.edgeInputs.paper.action1,
        switchPressed: room.edgeInputs.paper.sw,
      },
      scissors: {
        ...room.inputs.scissors,
        action1Pressed: room.edgeInputs.scissors.action1,
        switchPressed: room.edgeInputs.scissors.sw,
      },
    };
    room.edgeInputs.rock.action1 = false;
    room.edgeInputs.rock.sw = false;
    room.edgeInputs.paper.action1 = false;
    room.edgeInputs.paper.sw = false;
    room.edgeInputs.scissors.action1 = false;
    room.edgeInputs.scissors.sw = false;

    room.engine.step(TUNING.FIXED_DT, tickInputs);

    // Broadcast at 30Hz (every 2 ticks) OR immediately when important events happen
    const hasEvents = room.engine.getSnapshot(false).events.length > 0;
    if (hasEvents || room.engine.tick - room.lastBroadcastTick >= 2) {
      room.lastBroadcastTick = room.engine.tick;
      const snap = room.engine.getSnapshot(true);
      const encoded = JSON.stringify({ type: 'match:state', snapshot: snap });
      for (const pid of room.players.keys()) {
        const c = clients.get(pid);
        if (c && c.ws.readyState === WebSocket.OPEN) {
          c.ws.send(encoded);
        }
      }
    }
  }
}, 1000 / 60);

async function startServer(): Promise<void> {
  const app = express();
  const server = http.createServer(app);

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, activeRooms: rooms.size });
  });

  // Authoritative WebSocket Server on /ws sharing port 3000
  const wss = new WebSocketServer({ server, path: '/ws' });
  wss.on('connection', (ws) => {
    const id = `c_${clientCounter++}_${Math.random().toString(36).slice(2, 6)}`;
    const client: ConnectedClient = { id, ws, name: 'Manager', roomCode: null };
    clients.set(id, client);
    sendJson(ws, { type: 'welcome', clientId: id });

    ws.on('message', (data) => {
      handleMessage(client, String(data));
    });

    ws.on('close', () => {
      removeClientFromRoom(client);
      clients.delete(id);
    });
  });

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`[Tesseract] Server running at http://0.0.0.0:${PORT} (WS at /ws)`);
  });
}

void startServer();
