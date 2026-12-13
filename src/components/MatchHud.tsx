import React, { useRef, useState } from 'react';
import { Gamepad2, LogOut, Volume2, VolumeX } from 'lucide-react';
import { FACTIONS, FACTION_META, TUNING, type FactionId } from '../game/tuning';
import type { ConnectionStatus, MatchSnapshot } from '../game/types';
import { FactionIcon } from './FactionIcon';

export interface TouchControlCallbacks {
  onMoveChange: (x: number, z: number) => void;
  onAction1Press: () => void;
  onAction2Change: (down: boolean) => void;
  onSwitchPress: () => void;
}

interface MatchHudProps {
  snapshot: MatchSnapshot;
  localFaction: FactionId;
  caption: string | null;
  captionFaction: FactionId | null;
  muted: boolean;
  onToggleMute: () => void;
  onExitToTitle: () => void;
  showTouchControls: boolean;
  onToggleTouchControls: () => void;
  isOnline: boolean;
  connectionStatus: ConnectionStatus;
  roomCode: string | null;
  touchCallbacks: TouchControlCallbacks;
}

function formatClock(sec: number): string {
  const clamped = Math.max(0, Math.ceil(sec));
  const m = Math.floor(clamped / 60);
  const s = clamped % 60;
  return `${m}:${s < 10 ? '0' : ''}${s}`;
}

export function MatchHud({
  snapshot,
  localFaction,
  caption,
  captionFaction,
  muted,
  onToggleMute,
  onExitToTitle,
  showTouchControls,
  onToggleTouchControls,
  isOnline,
  connectionStatus,
  roomCode,
  touchCallbacks,
}: MatchHudProps) {
  const manager = snapshot.managers[localFaction];
  const selected = snapshot.athletes.find((a) => a.id === manager.selectedAthleteId) ?? null;
  const hasBall = Boolean(selected && snapshot.ball.carrierId === selected.id);
  const meta = FACTION_META[localFaction];

  const chargePct =
    selected && !hasBall
      ? Math.min(1, selected.chargingHoldSec / TUNING.SIGNATURE_HOLD_MIN)
      : 0;
  const sigReady = Boolean(selected && !hasBall && selected.chargeReady);
  const isRecovering = Boolean(selected && selected.actionPhase === 'recovery');

  // Independent multi-touch pointer tracking for simultaneous movement + action
  const stickBaseRef = useRef<HTMLDivElement | null>(null);
  const stickPointerId = useRef<number | null>(null);
  const [knobOffset, setKnobOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const action2PointerId = useRef<number | null>(null);
  const [action2PressedUi, setAction2PressedUi] = useState(false);

  const updateStickFromPointer = (clientX: number, clientY: number) => {
    const el = stickBaseRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const maxR = rect.width * 0.38;
    const dx = clientX - cx;
    const dy = clientY - cy;
    const dist = Math.hypot(dx, dy);
    const clamped = Math.min(dist, maxR);
    const nx = dist > 2 ? dx / dist : 0;
    const ny = dist > 2 ? dy / dist : 0;
    const normMag = clamped / maxR;

    setKnobOffset({ x: nx * clamped, y: ny * clamped });
    touchCallbacks.onMoveChange(nx * normMag, ny * normMag);
  };

  const handleStickDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (stickPointerId.current !== null) return;
    stickPointerId.current = e.pointerId;
    e.currentTarget.setPointerCapture(e.pointerId);
    updateStickFromPointer(e.clientX, e.clientY);
  };

  const handleStickMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (stickPointerId.current !== e.pointerId) return;
    updateStickFromPointer(e.clientX, e.clientY);
  };

  const handleStickUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (stickPointerId.current !== e.pointerId) return;
    stickPointerId.current = null;
    setKnobOffset({ x: 0, y: 0 });
    touchCallbacks.onMoveChange(0, 0);
  };

  const handleAction2Down = (e: React.PointerEvent<HTMLButtonElement>) => {
    e.preventDefault();
    if (action2PointerId.current !== null) return;
    action2PointerId.current = e.pointerId;
    e.currentTarget.setPointerCapture(e.pointerId);
    setAction2PressedUi(true);
    touchCallbacks.onAction2Change(true);
  };

  const handleAction2Up = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (action2PointerId.current !== e.pointerId) return;
    action2PointerId.current = null;
    setAction2PressedUi(false);
    touchCallbacks.onAction2Change(false);
  };

  return (
    <div className="pointer-events-none fixed inset-0 z-20 flex flex-col justify-between p-3 sm:p-4">
      {/* TOP BAR: Broadcast Scoreboard & Utility Controls */}
      <div className="flex items-start justify-between gap-3">
        {/* Left: Compact Match Mode & Real Online Status */}
        <div className="pointer-events-auto flex items-center gap-2 bg-[#0b1017]/90 border border-slate-700/70 rounded-lg px-3 py-1.5 text-xs text-slate-300">
          <span
            className="inline-flex items-center gap-1.5 font-semibold"
            style={{ color: meta.colorHex }}
          >
            <FactionIcon faction={localFaction} className="w-4 h-4" />
            <span>{meta.name}</span>
          </span>
          <span className="text-slate-600" aria-hidden="true">
            ·
          </span>
          {isOnline ? (
            <span className="text-slate-200 whitespace-nowrap">
              Room {roomCode ?? '—'} ·{' '}
              <span
                className={
                  connectionStatus === 'connected'
                    ? 'text-emerald-400'
                    : connectionStatus === 'connecting'
                      ? 'text-amber-400'
                      : 'text-rose-400'
                }
              >
                {connectionStatus === 'connected'
                  ? 'Connected'
                  : connectionStatus === 'connecting'
                    ? 'Connecting'
                    : 'Offline'}
              </span>
            </span>
          ) : (
            <span className="text-slate-400 whitespace-nowrap">Quick Play</span>
          )}
        </div>

        {/* Center: Clean Broadcast Scoreboard */}
        <div className="bg-[#0b1017]/92 border border-slate-700/80 rounded-lg px-4 py-1.5 flex items-center gap-4 sm:gap-5 shadow-lg">
          {FACTIONS.map((f) => {
            const fm = FACTION_META[f];
            const isLocal = f === localFaction;
            const benched = snapshot.benchCounts[f];
            return (
              <div key={f} className="flex items-center gap-2">
                <span style={{ color: fm.colorHex }}>
                  <FactionIcon faction={f} className="w-4 h-4 sm:w-5 sm:h-5" />
                </span>
                <div className="flex flex-col leading-none">
                  <span
                    className={`text-[11px] font-semibold tracking-wide ${
                      isLocal ? 'text-white' : 'text-slate-400'
                    }`}
                  >
                    {fm.name}
                  </span>
                  {benched > 0 && (
                    <span className="text-[10px] text-rose-400 font-mono-tabular mt-0.5">
                      {benched} out
                    </span>
                  )}
                </div>
                <span
                  className="font-mono-tabular text-lg sm:text-xl font-bold"
                  style={{ color: fm.colorHex }}
                >
                  {snapshot.scores[f]}
                </span>
              </div>
            );
          })}

          <div className="h-6 w-px bg-slate-700/80" aria-hidden="true" />

          <div className="font-mono-tabular text-base sm:text-lg font-bold text-slate-100 min-w-[3.2rem] text-center">
            {formatClock(snapshot.clockSec)}
          </div>
        </div>

        {/* Right: Audio Mute, Touch Pad Toggle, Exit */}
        <div className="pointer-events-auto flex items-center gap-1.5">
          <button
            type="button"
            onClick={onToggleTouchControls}
            aria-label="Toggle touch controls"
            title="Toggle on-screen touch controls"
            className={`h-9 px-2.5 rounded-lg border text-xs font-semibold flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              showTouchControls
                ? 'bg-slate-800 border-slate-500 text-white'
                : 'bg-[#0b1017]/90 border-slate-700/70 text-slate-300 hover:text-white'
            }`}
          >
            <Gamepad2 className="w-4 h-4" />
            <span className="hidden md:inline">Touch Pad</span>
          </button>
          <button
            type="button"
            onClick={onToggleMute}
            aria-label={muted ? 'Unmute audio' : 'Mute audio'}
            title={muted ? 'Unmute audio' : 'Mute audio'}
            className="h-9 w-9 rounded-lg bg-[#0b1017]/90 border border-slate-700/70 text-slate-200 hover:text-white flex items-center justify-center transition-colors cursor-pointer"
          >
            {muted ? <VolumeX className="w-4 h-4 text-rose-400" /> : <Volume2 className="w-4 h-4" />}
          </button>
          <button
            type="button"
            onClick={onExitToTitle}
            aria-label="Return to title screen"
            title="Return to title screen"
            className="h-9 px-2.5 rounded-lg bg-[#0b1017]/90 border border-slate-700/70 text-slate-300 hover:text-white text-xs font-semibold flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <LogOut className="w-4 h-4" />
            <span className="hidden sm:inline">Menu</span>
          </button>
        </div>
      </div>

      {/* STADIUM ANNOUNCEMENT CAPTION & LIVE CONTEXT READOUT */}
      <div className="flex flex-col items-center gap-2 mt-2">
        {caption && (
          <div
            className="bg-[#0b1017]/92 border px-5 py-2 rounded-lg text-center shadow-lg max-w-xl"
            style={{
              borderColor: captionFaction ? FACTION_META[captionFaction].colorHex : '#475569',
            }}
          >
            <p className="font-display text-base sm:text-xl font-bold tracking-wide text-white">
              {caption}
            </p>
          </div>
        )}

        {snapshot.restartProtectionTimer > 0 && snapshot.restartFaction && (
          <div className="bg-[#0b1017]/88 border border-slate-700 px-3.5 py-1 rounded text-xs text-slate-200 font-medium">
            {FACTION_META[snapshot.restartFaction].name} Restart Protected ·{' '}
            <span className="font-mono-tabular">
              {snapshot.restartProtectionTimer.toFixed(1)}s
            </span>
          </div>
        )}
      </div>

      {/* BOTTOM HUD: Context Labels & Simultaneous Multi-Touch Controls */}
      <div className="flex items-end justify-between gap-4 mt-auto">
        {/* Left: Touch Stick (when enabled) OR Compact Context Readout */}
        {showTouchControls ? (
          <div
            ref={stickBaseRef}
            onPointerDown={handleStickDown}
            onPointerMove={handleStickMove}
            onPointerUp={handleStickUp}
            onPointerCancel={handleStickUp}
            className="pointer-events-auto relative w-32 h-32 sm:w-36 sm:h-36 rounded-full bg-[#0b1017]/82 border-2 border-slate-600/80 flex items-center justify-center touch-none"
            aria-label="Movement joystick"
          >
            <div className="w-14 h-14 rounded-full border border-slate-700/80 pointer-events-none" />
            <div
              className="w-12 h-12 rounded-full border-2 pointer-events-none transition-transform duration-75"
              style={{
                backgroundColor: `${meta.colorHex}cc`,
                borderColor: meta.accentHex,
                transform: `translate(${knobOffset.x}px, ${knobOffset.y}px)`,
              }}
            />
          </div>
        ) : (
          <div className="bg-[#0b1017]/88 border border-slate-700/75 rounded-lg px-3.5 py-2 text-xs text-slate-300 flex flex-wrap items-center gap-x-4 gap-y-1">
            <span>
              <strong className="text-white font-mono-tabular">WASD / Arrows</strong> Move &amp; Aim
            </span>
            <span>
              <strong className="text-white font-mono-tabular">J</strong>{' '}
              <span style={{ color: hasBall ? '#34d399' : '#e2e8f0' }}>
                {hasBall ? 'Pass' : 'Poke'}
              </span>
            </span>
            <span>
              <strong className="text-white font-mono-tabular">K</strong>{' '}
              <span style={{ color: hasBall ? '#fbbf24' : sigReady ? '#ffffff' : '#e2e8f0' }}>
                {hasBall
                  ? 'Shoot'
                  : sigReady
                    ? `Release: ${meta.signatureName}`
                    : `Tap Clash · Hold ${meta.signatureName}`}
              </span>
            </span>
            <span>
              <strong className="text-white font-mono-tabular">Q</strong> Switch
            </span>
          </div>
        )}

        {/* Center Status Strip (Aimed Goal + Signature Ready Cue) */}
        <div className="hidden sm:flex flex-col items-center gap-1.5 pb-1">
          {sigReady && (
            <div
              className="px-3.5 py-1 rounded-md font-display text-sm font-bold tracking-wide text-slate-950"
              style={{ backgroundColor: meta.accentHex }}
            >
              {meta.signatureName} Ready — Release K
            </div>
          )}
          {isRecovering && (
            <div className="px-3 py-0.5 rounded bg-[#0b1017]/90 border border-slate-600 text-xs text-slate-300">
              Recovering
            </div>
          )}
          <div className="bg-[#0b1017]/88 border border-slate-700/70 rounded-md px-3 py-1 text-xs text-slate-300 flex items-center gap-2.5">
            <span>
              {hasBall ? 'In Possession' : 'Off Ball'}
            </span>
            <span className="text-slate-600" aria-hidden="true">
              ·
            </span>
            {hasBall && manager.aimedGoalFaction ? (
              <span className="font-semibold text-white">
                Aimed Goal:{' '}
                <span style={{ color: FACTION_META[manager.aimedGoalFaction].colorHex }}>
                  {FACTION_META[manager.aimedGoalFaction].name}
                </span>
              </span>
            ) : (
              <span className="text-slate-400">
                {meta.signatureName}: {meta.signatureHint}
              </span>
            )}
          </div>
        </div>

        {/* Right: Touch Action Buttons (Pass/Poke, Shoot/Clash, smaller Switch) */}
        {showTouchControls ? (
          <div className="pointer-events-auto flex items-end gap-2.5 touch-none">
            {/* Smaller Switch Button */}
            <button
              type="button"
              onPointerDown={(e) => {
                e.preventDefault();
                touchCallbacks.onSwitchPress();
              }}
              className="w-12 h-12 rounded-full bg-[#0b1017]/90 border border-slate-500 text-slate-100 text-xs font-bold flex flex-col items-center justify-center active:scale-95 transition-transform cursor-pointer"
              aria-label="Switch athlete"
            >
              <span>Switch</span>
            </button>

            {/* First Touch Button: Pass / Poke */}
            <button
              type="button"
              onPointerDown={(e) => {
                e.preventDefault();
                touchCallbacks.onAction1Press();
              }}
              className="w-16 h-16 sm:w-[70px] sm:h-[70px] rounded-full bg-[#0f172a]/92 border-2 border-slate-300 text-white font-display text-sm font-bold flex flex-col items-center justify-center active:scale-95 transition-transform cursor-pointer"
              aria-label={hasBall ? 'Pass' : 'Poke'}
            >
              <span>{hasBall ? 'Pass' : 'Poke'}</span>
              <span className="text-[10px] font-mono-tabular text-slate-400">J</span>
            </button>

            {/* Second Touch Button: Shoot / Clash (Hold for Signature) */}
            <button
              type="button"
              onPointerDown={handleAction2Down}
              onPointerUp={handleAction2Up}
              onPointerCancel={handleAction2Up}
              className="relative w-[76px] h-[76px] sm:w-20 sm:h-20 rounded-full border-2 font-display text-sm font-bold flex flex-col items-center justify-center transition-transform cursor-pointer"
              style={{
                backgroundColor: sigReady
                  ? meta.accentHex
                  : action2PressedUi
                    ? meta.colorHex
                    : 'rgba(15, 23, 42, 0.94)',
                borderColor: sigReady ? '#ffffff' : meta.colorHex,
                color: sigReady ? '#0b1017' : '#ffffff',
                transform: action2PressedUi ? 'scale(0.95)' : 'scale(1)',
              }}
              aria-label={hasBall ? 'Shoot' : 'Clash or Signature'}
            >
              <span>{hasBall ? 'Shoot' : sigReady ? meta.signatureName.split(' ')[0] : 'Clash'}</span>
              <span
                className="text-[10px] font-mono-tabular"
                style={{ color: sigReady ? '#0b1017' : '#cbd5e1' }}
              >
                {hasBall ? 'K' : sigReady ? 'Release' : 'Hold: Sig'}
              </span>
              {!hasBall && chargePct > 0.05 && (
                <svg
                  className="absolute inset-0 w-full h-full -rotate-90 pointer-events-none"
                  viewBox="0 0 80 80"
                >
                  <circle
                    cx="40"
                    cy="40"
                    r="36"
                    fill="none"
                    stroke={sigReady ? '#ffffff' : meta.colorHex}
                    strokeWidth="4"
                    strokeDasharray={`${chargePct * 226} 226`}
                  />
                </svg>
              )}
            </button>
          </div>
        ) : (
          /* Desktop compact live action indicator mirroring possession state */
          <div className="bg-[#0b1017]/88 border border-slate-700/75 rounded-lg px-3.5 py-2 flex items-center gap-3 text-xs">
            <div className="flex flex-col items-center min-w-[44px]">
              <span className="font-mono-tabular text-[10px] text-slate-400">J</span>
              <span className="font-display font-bold text-sm text-white">
                {hasBall ? 'Pass' : 'Poke'}
              </span>
            </div>
            <div className="h-6 w-px bg-slate-700" aria-hidden="true" />
            <div className="flex flex-col items-center min-w-[68px]">
              <span className="font-mono-tabular text-[10px] text-slate-400">K</span>
              <span
                className="font-display font-bold text-sm"
                style={{ color: sigReady ? meta.accentHex : meta.colorHex }}
              >
                {hasBall ? 'Shoot' : sigReady ? 'Release!' : 'Clash'}
              </span>
            </div>
            <div className="h-6 w-px bg-slate-700" aria-hidden="true" />
            <div className="flex flex-col items-center min-w-[44px]">
              <span className="font-mono-tabular text-[10px] text-slate-400">Q</span>
              <span className="font-display font-bold text-sm text-slate-200">Switch</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
