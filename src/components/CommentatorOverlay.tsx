import { useEffect, useMemo, useState } from 'react';
import {
  COMMENTATOR_ATLAS_URLS,
  computeFrameSpritePlacement,
  evaluateCommentatorAnimation,
  resolveAtlasUrl,
  type CommentatorsManifest,
} from '../commentary/commentatorManifest';
import type { ActiveCommentatorCue } from '../commentary/commentaryDirector';
import { FACTIONS, FACTION_META, type FactionId } from '../game/tuning';
import { FactionIcon } from './FactionIcon';

interface CommentatorOverlayProps {
  cue: ActiveCommentatorCue | null;
  manifest: CommentatorsManifest;
  showTouchControls: boolean;
  nowMs: number;
}

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState<boolean>(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return false;
    }
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = (e: MediaQueryListEvent) => setReduced(e.matches);
    setReduced(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  return reduced;
}

function useIsNarrowViewport(): boolean {
  const [narrow, setNarrow] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return window.innerWidth < 768;
  });

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onResize = () => setNarrow(window.innerWidth < 768);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  return narrow;
}

const EXIT_FADE_MS = 220;
const ENTER_FADE_MS = 180;

export function CommentatorOverlay({
  cue,
  manifest,
  showTouchControls,
  nowMs,
}: CommentatorOverlayProps) {
  const reducedMotion = usePrefersReducedMotion();
  const isNarrow = useIsNarrowViewport();
  const [failedAtlases, setFailedAtlases] = useState<Record<FactionId, boolean>>({
    rock: false,
    paper: false,
    scissors: false,
  });

  // Preload all three claymation PNG atlases once so the first pop-up is instantaneous
  useEffect(() => {
    if (typeof Image === 'undefined') return;
    const preloaded: HTMLImageElement[] = [];
    for (const f of FACTIONS) {
      const img = new Image();
      img.src = resolveAtlasUrl(f, COMMENTATOR_ATLAS_URLS[f]);
      preloaded.push(img);
    }
    return () => {
      preloaded.length = 0;
    };
  }, []);

  const isCompact = showTouchControls || isNarrow;
  const portraitSize = isCompact ? 80 : 128;

  const anim = useMemo(() => {
    if (!cue) return null;
    const elapsedMs = Math.max(0, nowMs - cue.startedAtMs);
    const sample = evaluateCommentatorAnimation(cue.plan, elapsedMs, manifest);
    const remainingMs = Math.max(0, cue.plan.totalDurationMs - elapsedMs);
    return {
      elapsedMs,
      remainingMs,
      phase: sample.phase,
      frameIndex: sample.frameIndex,
    };
  }, [cue, manifest, nowMs]);

  if (!cue || !anim || anim.phase === 'done') {
    return null;
  }

  const meta = FACTION_META[cue.faction];
  const atlasUrl = resolveAtlasUrl(cue.faction, manifest.commentators[cue.faction]?.atlas);
  const placement = computeFrameSpritePlacement(
    anim.frameIndex,
    portraitSize,
    manifest.atlas,
  );

  // Subtle compositor-only entrance/exit; completely removed when prefers-reduced-motion is active
  let opacity = 1;
  let translateY = 0;
  let scale = 1;
  if (!reducedMotion) {
    if (anim.elapsedMs < ENTER_FADE_MS) {
      const t = Math.min(1, anim.elapsedMs / ENTER_FADE_MS);
      const ease = 1 - Math.pow(1 - t, 3);
      opacity = ease;
      translateY = (1 - ease) * 12;
      scale = 0.96 + ease * 0.04;
    } else if (anim.remainingMs < EXIT_FADE_MS) {
      const t = Math.max(0, anim.remainingMs / EXIT_FADE_MS);
      opacity = t;
      translateY = (1 - t) * 8;
      scale = 0.97 + t * 0.03;
    }
  }

  const positionClass = isCompact
    ? 'bottom-[9.5rem] right-3 max-w-[min(300px,calc(100vw-24px))]'
    : 'bottom-[4.75rem] right-4 max-w-[390px]';

  return (
    <aside
      aria-live="polite"
      aria-atomic="true"
      data-testid="commentator-overlay"
      data-commentator-faction={cue.faction}
      data-commentator-trigger={cue.trigger}
      data-commentator-phase={anim.phase}
      data-commentator-frame={anim.frameIndex}
      data-reduced-motion={reducedMotion ? 'true' : 'false'}
      className={`pointer-events-none select-none fixed z-30 ${positionClass}`}
      style={{
        opacity,
        transform: reducedMotion
          ? 'none'
          : `translate3d(0, ${translateY.toFixed(2)}px, 0) scale(${scale.toFixed(4)})`,
        transformOrigin: `${placement.pivotOriginXPercent}% ${placement.pivotOriginYPercent}%`,
      }}
    >
      <div
        className={`relative flex items-end bg-[#0b1017]/94 backdrop-blur-sm border border-slate-700/85 rounded-lg shadow-2xl ${
          isCompact ? 'gap-2.5 pr-3 pl-2 py-2' : 'gap-3.5 pr-4 pl-2.5 py-2.5'
        }`}
        style={{
          boxShadow: '0 14px 32px rgba(2, 6, 23, 0.65)',
        }}
      >
        {/* Fixed-dimension portrait frame anchored strictly on manifest bottom-centre pivot (256, 500) */}
        <div
          data-testid="commentator-portrait"
          data-pivot-x={placement.pivotLocalX.toFixed(3)}
          data-pivot-y={placement.pivotLocalY.toFixed(3)}
          className="relative shrink-0 overflow-hidden"
          style={{
            width: portraitSize,
            height: portraitSize,
            transformOrigin: `${placement.pivotOriginXPercent}% ${placement.pivotOriginYPercent}%`,
          }}
        >
          {failedAtlases[cue.faction] ? (
            <div className="w-full h-full rounded-md bg-slate-900/90 border border-slate-700 flex flex-col items-center justify-center gap-1">
              <span style={{ color: meta.colorHex }}>
                <FactionIcon faction={cue.faction} className="w-8 h-8" />
              </span>
              <span className="text-[10px] font-semibold text-slate-300">{meta.name}</span>
            </div>
          ) : (
            <img
              src={atlasUrl}
              alt={`${cue.name} claymation commentator`}
              referrerPolicy="no-referrer"
              draggable={false}
              onError={() =>
                setFailedAtlases((prev) =>
                  prev[cue.faction] ? prev : { ...prev, [cue.faction]: true },
                )
              }
              className="block select-none pointer-events-none"
              style={{
                width: placement.sheetWidth,
                height: placement.sheetHeight,
                maxWidth: 'none',
                maxHeight: 'none',
                transform: `translate3d(${placement.offsetX}px, ${placement.offsetY}px, 0)`,
                willChange: 'transform',
              }}
            />
          )}
        </div>

        {/* Name + Role + Stable Readable Caption */}
        <div className="min-w-0 flex-1 self-center py-0.5">
          <div className="flex items-baseline gap-1.5 min-w-0">
            <span
              data-testid="commentator-name"
              className={`font-display font-bold tracking-wide truncate ${
                isCompact ? 'text-xs' : 'text-sm'
              }`}
              style={{ color: meta.accentHex }}
            >
              {cue.name}
            </span>
            <span className="text-slate-600 text-[11px] shrink-0" aria-hidden="true">
              ·
            </span>
            <span className="text-[11px] text-slate-400 truncate">{cue.role}</span>
          </div>

          <p
            data-testid="commentator-caption"
            className={`mt-1 text-slate-50 font-medium leading-snug ${
              isCompact ? 'text-xs' : 'text-[13px]'
            }`}
          >
            {cue.caption}
          </p>
        </div>

        {/* Subtle faction-colored bottom hairline */}
        <div
          aria-hidden="true"
          className="absolute left-2.5 right-2.5 bottom-0 h-[2px] rounded-full opacity-80"
          style={{ backgroundColor: meta.colorHex }}
        />
      </div>
    </aside>
  );
}
