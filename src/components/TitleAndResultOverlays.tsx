import { RotateCcw, Users, Volume2, VolumeX } from 'lucide-react';
import { FACTIONS, FACTION_META, type FactionId } from '../game/tuning';
import type { MatchSnapshot } from '../game/types';
import { FactionIcon } from './FactionIcon';

interface TitleOverlayProps {
  selectedFaction: FactionId;
  onSelectFaction: (f: FactionId) => void;
  onStartQuickPlay: () => void;
  onOpenPrivateRoom: () => void;
  muted: boolean;
  onToggleMute: () => void;
}

export function TitleOverlay({
  selectedFaction,
  onSelectFaction,
  onStartQuickPlay,
  onOpenPrivateRoom,
  muted,
  onToggleMute,
}: TitleOverlayProps) {
  return (
    <div className="fixed inset-0 z-30 flex flex-col justify-between p-5 sm:p-8 bg-gradient-to-b from-[#070b11]/78 via-[#070b11]/38 to-[#070b11]/92">
      {/* Top Minimal Header */}
      <div className="flex items-center justify-between gap-4">
        <div className="font-display text-lg font-bold tracking-wider text-slate-100 whitespace-nowrap">
          RPS WARS: TESSERACT
        </div>
        <button
          type="button"
          onClick={onToggleMute}
          className="h-9 px-3 rounded-lg bg-[#0b1017]/90 border border-slate-700 text-xs font-semibold text-slate-200 hover:text-white flex items-center gap-1.5 cursor-pointer"
        >
          {muted ? <VolumeX className="w-4 h-4 text-rose-400" /> : <Volume2 className="w-4 h-4" />}
          <span>{muted ? 'Muted' : 'Audio On'}</span>
        </button>
      </div>

      {/* Center / Lower Focal Card leaving central 3D stadium visible */}
      <div className="w-full max-w-3xl mx-auto flex flex-col items-center text-center gap-5 my-auto">
        <div className="space-y-2">
          <p className="text-sm sm:text-base font-semibold tracking-widest text-amber-400 uppercase">
            Welcome to the Tesseract
          </p>
          <h1
            className="font-display text-4xl sm:text-6xl font-bold tracking-tight text-white leading-none"
            style={{ textWrap: 'balance' }}
          >
            RPS WARS: TESSERACT
          </h1>
          <p className="text-sm sm:text-base text-slate-300 max-w-xl mx-auto">
            1v1v1 hexagonal arcade football. Eleven athletes per squad, three goals, one ball, and timing-driven signature clashes.
          </p>
        </div>

        {/* Squad Selector */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 w-full text-left">
          {FACTIONS.map((f) => {
            const fm = FACTION_META[f];
            const active = f === selectedFaction;
            return (
              <button
                key={f}
                type="button"
                onClick={() => onSelectFaction(f)}
                className="p-4 rounded-xl border transition-colors cursor-pointer"
                style={{
                  backgroundColor: active ? 'rgba(15, 23, 42, 0.96)' : 'rgba(11, 16, 23, 0.84)',
                  borderColor: active ? fm.colorHex : 'rgba(71, 85, 105, 0.55)',
                }}
              >
                <div className="flex items-center justify-between">
                  <span
                    className="inline-flex items-center gap-2 font-display text-lg font-bold"
                    style={{ color: fm.colorHex }}
                  >
                    <FactionIcon faction={f} className="w-5 h-5" />
                    {fm.name}
                  </span>
                  <span className="text-[11px] font-medium text-slate-400">
                    Beats {FACTION_META[fm.beats].name}
                  </span>
                </div>
                <div className="mt-2.5 space-y-1 text-xs">
                  <div className="text-slate-100">
                    <span className="text-slate-400">Pressure vs {FACTION_META[fm.beats].name}:</span>{' '}
                    <span className="font-semibold">
                      {f === 'rock' ? 'Shoulder Drive' : f === 'paper' ? 'Wrap' : 'Cut the Lane'}
                    </span>
                  </div>
                  <div className="text-slate-100">
                    <span className="text-slate-400">Reversal vs {FACTION_META[fm.losesTo].name}:</span>{' '}
                    <span className="font-semibold">
                      {f === 'rock' ? 'Brace' : f === 'paper' ? 'Fold & Wrap' : 'Cross-Cut'}
                    </span>
                  </div>
                </div>
              </button>
            );
          })}
        </div>

        {/* Primary CTA + Private Room */}
        <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
          <button
            type="button"
            onClick={onStartQuickPlay}
            className="px-7 py-3 rounded-xl font-display text-base font-bold tracking-wide text-slate-950 transition-colors cursor-pointer whitespace-nowrap"
            style={{ backgroundColor: FACTION_META[selectedFaction].colorHex }}
          >
            Quick Play as {FACTION_META[selectedFaction].name}
          </button>
          <button
            type="button"
            onClick={onOpenPrivateRoom}
            className="px-5 py-3 rounded-xl bg-[#0f1622]/92 hover:bg-slate-800 border border-slate-600 text-slate-100 font-semibold text-sm flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap"
          >
            <Users className="w-4 h-4" />
            Private Room (3P)
          </button>
        </div>
      </div>

      {/* Bottom Compact Controls Summary */}
      <div className="flex flex-wrap items-center justify-center gap-x-5 gap-y-1 text-xs text-slate-400">
        <span>WASD / Arrows / Touch Stick: Move &amp; Aim</span>
        <span aria-hidden="true">·</span>
        <span>J: Pass / Poke</span>
        <span aria-hidden="true">·</span>
        <span>K: Shoot / Tap Clash / Hold &amp; Release Signature</span>
        <span aria-hidden="true">·</span>
        <span>Q: Switch</span>
      </div>
    </div>
  );
}

interface ResultOverlayProps {
  snapshot: MatchSnapshot;
  localFaction: FactionId;
  onRematch: () => void;
  onExitToTitle: () => void;
}

export function ResultOverlay({
  snapshot,
  localFaction,
  onRematch,
  onExitToTitle,
}: ResultOverlayProps) {
  const winners = snapshot.winners;
  const isSharedWin = winners.length > 1;
  const headline =
    winners.length === 1
      ? `${FACTION_META[winners[0]].name} Wins the Tesseract`
      : winners.length === 3
        ? 'Three-Way Draw — All Factions Share Victory'
        : `${winners.map((w) => FACTION_META[w].name).join(' & ')} Share Victory`;

  const didLocalWin = winners.includes(localFaction);

  return (
    <div className="fixed inset-0 z-30 flex items-center justify-center bg-[#070b11]/84 p-4">
      <div className="w-full max-w-lg bg-[#0f1622] border border-slate-700 rounded-xl p-6 text-center shadow-2xl">
        <p className="text-xs font-semibold uppercase tracking-widest text-slate-400">
          Full Time · 3:00 Completed
        </p>
        <h2
          className="font-display text-3xl sm:text-4xl font-bold text-white mt-2"
          style={{ textWrap: 'balance' }}
        >
          {headline}
        </h2>
        <p className="text-sm text-slate-300 mt-1">
          {didLocalWin
            ? isSharedWin
              ? `${FACTION_META[localFaction].name} finished tied at the top.`
              : `${FACTION_META[localFaction].name} claimed the stadium.`
            : `${FACTION_META[localFaction].name} finished with ${snapshot.scores[localFaction]} goals.`}
        </p>

        {/* Final Score Table */}
        <div className="mt-6 grid grid-cols-3 gap-3">
          {FACTIONS.map((f) => {
            const fm = FACTION_META[f];
            const isWinner = winners.includes(f);
            return (
              <div
                key={f}
                className="p-4 rounded-lg border"
                style={{
                  backgroundColor: isWinner ? `${fm.colorHex}1e` : '#0b1017',
                  borderColor: isWinner ? fm.colorHex : '#1e293b',
                }}
              >
                <div className="flex items-center justify-center gap-1.5" style={{ color: fm.colorHex }}>
                  <FactionIcon faction={f} className="w-5 h-5" />
                  <span className="font-display font-bold text-base">{fm.name}</span>
                </div>
                <div className="font-mono-tabular text-3xl font-bold text-white mt-2">
                  {snapshot.scores[f]}
                </div>
                <div className="text-[11px] text-slate-400 mt-1">
                  {isWinner ? (isSharedWin ? 'Shared 1st' : 'Champion') : 'Goals'}
                </div>
              </div>
            );
          })}
        </div>

        {/* Rematch & Title Buttons */}
        <div className="mt-6 flex items-center justify-center gap-3">
          <button
            type="button"
            onClick={onRematch}
            className="px-6 py-2.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-display font-bold text-base flex items-center gap-2 transition-colors cursor-pointer"
          >
            <RotateCcw className="w-4 h-4" />
            Rematch
          </button>
          <button
            type="button"
            onClick={onExitToTitle}
            className="px-5 py-2.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-600 text-slate-100 font-semibold text-sm transition-colors cursor-pointer"
          >
            Title Screen
          </button>
        </div>
      </div>
    </div>
  );
}
