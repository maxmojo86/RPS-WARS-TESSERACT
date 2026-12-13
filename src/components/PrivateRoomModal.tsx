import { useState } from 'react';
import { ArrowLeft, Check, RefreshCw, Users, Wifi, WifiOff } from 'lucide-react';
import { FACTIONS, FACTION_META, type FactionId } from '../game/tuning';
import type { ConnectionStatus, RoomStatePayload } from '../game/types';
import { FactionIcon } from './FactionIcon';

interface PrivateRoomModalProps {
  serverUrl: string;
  onServerUrlChange: (url: string) => void;
  connectionStatus: ConnectionStatus;
  statusDetail: string;
  errorMessage: string | null;
  clientId: string | null;
  room: RoomStatePayload | null;
  onReconnect: (url: string) => void;
  onCreateRoom: (playerName: string) => void;
  onJoinRoom: (code: string, playerName: string) => void;
  onLeaveRoom: () => void;
  onPickFaction: (faction: FactionId) => void;
  onToggleReady: () => void;
  onCloseToQuickPlay: () => void;
}

export function PrivateRoomModal({
  serverUrl,
  onServerUrlChange,
  connectionStatus,
  statusDetail,
  errorMessage,
  clientId,
  room,
  onReconnect,
  onCreateRoom,
  onJoinRoom,
  onLeaveRoom,
  onPickFaction,
  onToggleReady,
  onCloseToQuickPlay,
}: PrivateRoomModalProps) {
  const [playerName, setPlayerName] = useState('Manager');
  const [joinCode, setJoinCode] = useState('');
  const [showUrlConfig, setShowUrlConfig] = useState(false);

  const me = room?.players.find((p) => p.clientId === clientId) ?? null;
  const isConnected = connectionStatus === 'connected';

  return (
    <div className="fixed inset-0 z-30 flex items-center justify-center bg-[#070b11]/86 p-4">
      <div className="w-full max-w-xl bg-[#0f1622] border border-slate-700/80 rounded-xl p-6 shadow-2xl text-slate-100">
        {/* Header */}
        <div className="flex items-center justify-between gap-4 pb-4 border-b border-slate-800">
          <div>
            <h2 className="font-display text-2xl font-bold tracking-tight text-white">
              Private Room (3 Humans)
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Authoritative WebSocket match · Choose unique Rock, Paper, and Scissors seats
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              if (room) onLeaveRoom();
              onCloseToQuickPlay();
            }}
            className="px-3 py-1.5 rounded-lg border border-slate-700 text-xs font-semibold text-slate-300 hover:text-white hover:border-slate-500 flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Back
          </button>
        </div>

        {/* Real Live Connection Status + Configurable Server URL */}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2">
            {isConnected ? (
              <Wifi className="w-4 h-4 text-emerald-400" />
            ) : (
              <WifiOff className="w-4 h-4 text-rose-400" />
            )}
            <span
              className={
                isConnected
                  ? 'text-emerald-400 font-semibold'
                  : connectionStatus === 'connecting'
                    ? 'text-amber-400 font-semibold'
                    : 'text-rose-400 font-semibold'
              }
            >
              {connectionStatus === 'connected'
                ? 'Online Connected'
                : connectionStatus === 'connecting'
                  ? 'Connecting...'
                  : 'Server Offline / Unreachable'}
            </span>
            <span className="text-slate-500" aria-hidden="true">
              ·
            </span>
            <span className="text-slate-400 truncate max-w-[240px]">{statusDetail}</span>
          </div>

          <button
            type="button"
            onClick={() => setShowUrlConfig((v) => !v)}
            className="text-sky-400 hover:text-sky-300 font-semibold underline cursor-pointer"
          >
            {showUrlConfig ? 'Hide Server URL' : 'Server URL'}
          </button>
        </div>

        {showUrlConfig && (
          <div className="mt-3 flex gap-2">
            <input
              type="text"
              value={serverUrl}
              onChange={(e) => onServerUrlChange(e.target.value)}
              placeholder="wss://your-server-host/ws"
              className="flex-1 bg-[#0b1017] border border-slate-700 rounded-lg px-3 py-2 text-xs font-mono-tabular text-slate-100 focus:outline-none focus:border-sky-400"
            />
            <button
              type="button"
              onClick={() => onReconnect(serverUrl)}
              className="px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-600 text-xs font-semibold text-white flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Connect
            </button>
          </div>
        )}

        {errorMessage && (
          <div className="mt-3 px-3.5 py-2 rounded-lg bg-rose-950/70 border border-rose-700/80 text-xs text-rose-200">
            {errorMessage}
          </div>
        )}

        {/* Room Create / Join OR Active Lobby */}
        {!room ? (
          <div className="mt-5 space-y-4">
            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                Manager Name
              </label>
              <input
                type="text"
                value={playerName}
                maxLength={18}
                onChange={(e) => setPlayerName(e.target.value)}
                className="w-full bg-[#0b1017] border border-slate-700 rounded-lg px-3.5 py-2.5 text-sm text-white focus:outline-none focus:border-sky-400"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
              <div className="p-4 rounded-lg bg-[#0b1017] border border-slate-800 flex flex-col justify-between gap-3">
                <div>
                  <h3 className="font-display text-base font-bold text-white">Host New Room</h3>
                  <p className="text-xs text-slate-400 mt-1">
                    Generate a 4-letter room code and invite two friends.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={!isConnected}
                  onClick={() => onCreateRoom(playerName.trim() || 'Manager')}
                  className="w-full py-2.5 px-4 rounded-lg bg-amber-500 hover:bg-amber-400 disabled:opacity-45 text-slate-950 font-semibold text-sm transition-colors cursor-pointer"
                >
                  Create Room
                </button>
              </div>

              <div className="p-4 rounded-lg bg-[#0b1017] border border-slate-800 flex flex-col justify-between gap-3">
                <div>
                  <h3 className="font-display text-base font-bold text-white">Join Room Code</h3>
                  <input
                    type="text"
                    value={joinCode}
                    maxLength={6}
                    onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
                    placeholder="e.g. K7MX"
                    className="mt-2 w-full bg-[#111927] border border-slate-700 rounded-md px-3 py-2 text-sm font-mono-tabular uppercase tracking-widest text-white focus:outline-none focus:border-sky-400"
                  />
                </div>
                <button
                  type="button"
                  disabled={!isConnected || joinCode.trim().length < 4}
                  onClick={() => onJoinRoom(joinCode, playerName.trim() || 'Manager')}
                  className="w-full py-2.5 px-4 rounded-lg bg-sky-500 hover:bg-sky-400 disabled:opacity-45 text-slate-950 font-semibold text-sm transition-colors cursor-pointer"
                >
                  Join Room
                </button>
              </div>
            </div>

            {!isConnected && (
              <p className="text-xs text-slate-400 pt-1">
                WebSocket server not reachable at <span className="font-mono-tabular text-slate-300">{serverUrl}</span>.
                You can configure a running <span className="font-mono-tabular text-slate-300">server.ts</span> URL above or play local Quick Play immediately.
              </p>
            )}
          </div>
        ) : (
          <div className="mt-5 space-y-5">
            {/* Room Code Banner */}
            <div className="flex items-center justify-between bg-[#0b1017] border border-slate-800 rounded-lg px-4 py-3">
              <div>
                <div className="text-xs text-slate-400">Room Code</div>
                <div className="font-mono-tabular text-2xl font-bold tracking-[0.25em] text-white">
                  {room.code}
                </div>
              </div>
              <div className="flex items-center gap-2 text-xs text-slate-300">
                <Users className="w-4 h-4 text-slate-400" />
                <span className="font-mono-tabular font-semibold">{room.players.length} / 3</span>
                <span>Managers</span>
              </div>
            </div>

            {/* Unique Faction Seats */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {FACTIONS.map((f) => {
                const fm = FACTION_META[f];
                const occupant = room.players.find((p) => p.faction === f) ?? null;
                const isMine = occupant?.clientId === clientId;
                const isTakenByOther = Boolean(occupant && !isMine);

                return (
                  <button
                    key={f}
                    type="button"
                    disabled={isTakenByOther}
                    onClick={() => onPickFaction(f)}
                    className="p-3.5 rounded-lg border text-left transition-colors cursor-pointer disabled:cursor-not-allowed"
                    style={{
                      backgroundColor: isMine ? `${fm.colorHex}20` : '#0b1017',
                      borderColor: isMine
                        ? fm.colorHex
                        : isTakenByOther
                          ? '#334155'
                          : '#1e293b',
                    }}
                  >
                    <div className="flex items-center justify-between">
                      <span
                        className="inline-flex items-center gap-1.5 font-display font-bold text-base"
                        style={{ color: fm.colorHex }}
                      >
                        <FactionIcon faction={f} className="w-4 h-4" />
                        {fm.name}
                      </span>
                      {occupant?.ready && (
                        <Check className="w-4 h-4 text-emerald-400" aria-label="Ready" />
                      )}
                    </div>
                    <div className="mt-2 text-xs text-slate-300 truncate">
                      {occupant ? (
                        <span>
                          {occupant.name} {isMine ? '(You)' : ''}
                        </span>
                      ) : (
                        <span className="text-slate-500">Open Seat — Click to Claim</span>
                      )}
                    </div>
                    <div className="mt-1 text-[11px] text-slate-500">
                      {occupant ? (occupant.ready ? 'Ready' : 'Not Ready') : fm.signatureName}
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Ready / Leave Actions */}
            <div className="flex items-center justify-between gap-3 pt-2 border-t border-slate-800">
              <button
                type="button"
                onClick={onLeaveRoom}
                className="px-4 py-2 rounded-lg border border-slate-700 text-xs font-semibold text-slate-300 hover:text-white cursor-pointer"
              >
                Leave Room
              </button>
              <div className="flex items-center gap-3">
                <span className="text-xs text-slate-400">
                  {room.players.length < 3
                    ? `Waiting for ${3 - room.players.length} more manager${3 - room.players.length > 1 ? 's' : ''}`
                    : 'All 3 seats filled — Ready up to kickoff'}
                </span>
                <button
                  type="button"
                  disabled={!me?.faction}
                  onClick={onToggleReady}
                  className={`px-5 py-2.5 rounded-lg font-semibold text-sm transition-colors whitespace-nowrap cursor-pointer ${
                    me?.ready
                      ? 'bg-emerald-500 hover:bg-emerald-400 text-slate-950'
                      : 'bg-white hover:bg-slate-200 text-slate-950'
                  }`}
                >
                  {me?.ready ? 'Ready ✓' : 'Ready Up'}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
