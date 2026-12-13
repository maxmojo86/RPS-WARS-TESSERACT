import type { FactionId } from '../game/tuning';

export type CommentatorClipName = 'idle' | 'talk' | 'reaction_a' | 'reaction_b';

export interface CommentatorAtlasConfig {
  width: number;
  height: number;
  columns: number;
  rows: number;
  frameWidth: number;
  frameHeight: number;
  origin: 'top-left';
  pivot: {
    x: number;
    y: number;
  };
}

export interface CommentatorCharacterManifest {
  name: string;
  role: string;
  atlas: string;
  frameOrder: string[];
  lines: Record<string, string>;
}

export interface CommentatorClipManifest {
  loop: boolean;
  frames: [number, number][]; // [frameIndex, durationMs]
}

export interface CommentatorsManifest {
  title: string;
  atlas: CommentatorAtlasConfig;
  commentators: Record<FactionId, CommentatorCharacterManifest>;
  clips: Record<CommentatorClipName, CommentatorClipManifest>;
}

/**
 * Exact local paths for the supplied manifest and RGBA PNG sprite atlases.
 */
export const COMMENTATOR_MANIFEST_URL = '/assets/aistudio/commentators_9d873e9a.json';

export const COMMENTATOR_ATLAS_URLS: Record<FactionId, string> = {
  rock: '/assets/aistudio/rock_e9dcadcb.png',
  paper: '/assets/aistudio/paper_08b92174.png',
  scissors: '/assets/aistudio/scissors_14021490.png',
};

/**
 * Mirrors /public/assets/aistudio/commentators_9d873e9a.json so kickoff and
 * deterministic headless tests have immediate access without awaiting fetch.
 */
export const DEFAULT_COMMENTATOR_MANIFEST: CommentatorsManifest = {
  title: 'RPS WARS: TESSERACT — Claymation Commentators',
  atlas: {
    width: 1536,
    height: 1024,
    columns: 3,
    rows: 2,
    frameWidth: 512,
    frameHeight: 512,
    origin: 'top-left',
    pivot: {
      x: 256,
      y: 500,
    },
  },
  commentators: {
    rock: {
      name: 'Vance Sterling',
      role: 'Dry play-by-play anchor',
      atlas: 'atlases/rock.png',
      frameOrder: ['idle', 'blink', 'talk_small', 'talk_wide', 'side_eye', 'laugh'],
      lines: {
        intro: 'Welcome to the Tesseract.',
        goal: 'One touch. That’ll do.',
        miss: 'He’s put it into next week.',
      },
    },
    paper: {
      name: 'Dr. Mara Chen',
      role: 'Calm tactical analyst',
      atlas: 'atlases/paper.png',
      frameOrder: ['idle', 'blink', 'talk_small', 'talk_wide', 'thinking', 'surprise'],
      lines: {
        intercept: 'She was moving before the pass left his foot.',
        reversal: 'Watch the footwork. That’s what opened the gap.',
        turnover: 'Both teams went for the ball. The third went for the space.',
      },
    },
    scissors: {
      name: 'Brix Kowalski',
      role: 'Excitable colour commentator',
      atlas: 'atlases/scissors.png',
      frameOrder: ['idle', 'blink', 'talk_small', 'talk_wide', 'gasp', 'cheer'],
      lines: {
        goal: 'THAT gap? He scored through THAT gap?',
        reversal: 'OHH! Rock never saw the cut!',
        late_goal: 'I was already packing up!',
      },
    },
  },
  clips: {
    idle: {
      loop: true,
      frames: [
        [0, 1400],
        [1, 100],
        [0, 900],
      ],
    },
    talk: {
      loop: true,
      frames: [
        [2, 110],
        [3, 105],
        [2, 100],
        [0, 85],
        [3, 115],
        [2, 85],
      ],
    },
    reaction_a: {
      loop: false,
      frames: [
        [0, 80],
        [4, 470],
        [2, 115],
        [0, 180],
      ],
    },
    reaction_b: {
      loop: false,
      frames: [
        [0, 70],
        [5, 520],
        [3, 125],
        [2, 100],
        [0, 180],
      ],
    },
  },
};

export function resolveAtlasUrl(
  faction: FactionId,
  manifestAtlasPath?: string,
): string {
  if (manifestAtlasPath && manifestAtlasPath.startsWith('/assets/')) {
    return manifestAtlasPath;
  }
  return COMMENTATOR_ATLAS_URLS[faction];
}

export async function loadCommentatorsManifest(): Promise<CommentatorsManifest> {
  if (typeof fetch !== 'function') return DEFAULT_COMMENTATOR_MANIFEST;
  try {
    const res = await fetch(COMMENTATOR_MANIFEST_URL);
    if (!res.ok) return DEFAULT_COMMENTATOR_MANIFEST;
    const data = (await res.json()) as Partial<CommentatorsManifest>;
    if (!data.atlas || !data.commentators || !data.clips) {
      return DEFAULT_COMMENTATOR_MANIFEST;
    }
    return data as CommentatorsManifest;
  } catch {
    return DEFAULT_COMMENTATOR_MANIFEST;
  }
}

export function getClipDurationMs(clip: CommentatorClipManifest): number {
  let total = 0;
  for (const [, ms] of clip.frames) {
    total += ms;
  }
  return total;
}

/**
 * Sample a frame index from a manifest clip at a given elapsed millisecond offset.
 */
export function sampleClipFrame(
  clip: CommentatorClipManifest,
  elapsedMs: number,
): number {
  if (clip.frames.length === 0) return 0;
  const total = getClipDurationMs(clip);
  if (total <= 0) return clip.frames[0][0];

  const t = clip.loop
    ? ((elapsedMs % total) + total) % total
    : Math.max(0, Math.min(elapsedMs, total - 0.001));

  let cursor = 0;
  for (const [frameIndex, durMs] of clip.frames) {
    cursor += durMs;
    if (t < cursor) return frameIndex;
  }
  return clip.frames[clip.frames.length - 1][0];
}

export type CommentatorPlaybackPhase = 'reaction' | 'talk' | 'idle' | 'done';

export interface CommentatorTimingPlan {
  reactionClip: 'reaction_a' | 'reaction_b' | null;
  reactionDurationMs: number;
  talkDurationMs: number;
  idleSettleMs: number;
  totalDurationMs: number;
}

export const IDLE_SETTLE_MS = 560;

/**
 * Computes a comfortable, short reading duration for mouth animation when no
 * external speech duration is driving it (e.g. muted, unavailable speech, or
 * captioned-only lines).
 */
export function computeReadingTalkDurationMs(caption: string): number {
  const words = caption.trim().split(/\s+/).filter(Boolean).length;
  const raw = 1050 + words * 175 + caption.length * 10;
  return Math.max(1350, Math.min(2850, Math.round(raw)));
}

/**
 * Builds the exact lead-in -> talk -> idle settle timeline using the millisecond
 * timings defined in commentators.json.
 */
export function buildCommentatorTimingPlan(
  reactionClip: 'reaction_a' | 'reaction_b' | null,
  caption: string,
  manifest: CommentatorsManifest = DEFAULT_COMMENTATOR_MANIFEST,
  overrideTalkDurationMs?: number,
): CommentatorTimingPlan {
  const reactionDurationMs = reactionClip
    ? getClipDurationMs(manifest.clips[reactionClip])
    : 0;
  const talkDurationMs =
    overrideTalkDurationMs !== undefined
      ? Math.max(600, overrideTalkDurationMs)
      : computeReadingTalkDurationMs(caption);
  const idleSettleMs = IDLE_SETTLE_MS;
  return {
    reactionClip,
    reactionDurationMs,
    talkDurationMs,
    idleSettleMs,
    totalDurationMs: reactionDurationMs + talkDurationMs + idleSettleMs,
  };
}

/**
 * Evaluates the current animation phase and sprite frame index (0..5) for a
 * commentator cue at `elapsedMs` since the pop-up started.
 */
export function evaluateCommentatorAnimation(
  plan: CommentatorTimingPlan,
  elapsedMs: number,
  manifest: CommentatorsManifest = DEFAULT_COMMENTATOR_MANIFEST,
): { phase: CommentatorPlaybackPhase; frameIndex: number } {
  const clamped = Math.max(0, elapsedMs);
  if (plan.reactionClip && clamped < plan.reactionDurationMs) {
    return {
      phase: 'reaction',
      frameIndex: sampleClipFrame(manifest.clips[plan.reactionClip], clamped),
    };
  }

  const talkElapsed = clamped - plan.reactionDurationMs;
  if (talkElapsed < plan.talkDurationMs) {
    return {
      phase: 'talk',
      frameIndex: sampleClipFrame(manifest.clips.talk, talkElapsed),
    };
  }

  const idleElapsed = talkElapsed - plan.talkDurationMs;
  if (idleElapsed < plan.idleSettleMs) {
    return {
      phase: 'idle',
      frameIndex: sampleClipFrame(manifest.clips.idle, idleElapsed),
    };
  }

  return {
    phase: 'done',
    frameIndex: 0,
  };
}

export interface FrameSpritePlacement {
  col: number;
  row: number;
  offsetX: number;
  offsetY: number;
  sheetWidth: number;
  sheetHeight: number;
  pivotOriginXPercent: number;
  pivotOriginYPercent: number;
  pivotLocalX: number;
  pivotLocalY: number;
}

/**
 * Computes exact pixel placement for a frame inside a fixed `displaySize x displaySize`
 * portrait viewport while keeping the bottom-centre pivot (256, 500) strictly fixed
 * across all 6 frames.
 */
export function computeFrameSpritePlacement(
  frameIndex: number,
  displaySize: number,
  atlas: CommentatorAtlasConfig = DEFAULT_COMMENTATOR_MANIFEST.atlas,
): FrameSpritePlacement {
  const maxFrames = atlas.columns * atlas.rows;
  const safeIndex = Math.max(0, Math.min(maxFrames - 1, Math.floor(frameIndex)));
  const col = safeIndex % atlas.columns;
  const row = Math.floor(safeIndex / atlas.columns);

  const scaleX = displaySize / atlas.frameWidth;
  const scaleY = displaySize / atlas.frameHeight;

  return {
    col,
    row,
    offsetX: -col * displaySize,
    offsetY: -row * displaySize,
    sheetWidth: displaySize * atlas.columns,
    sheetHeight: displaySize * atlas.rows,
    pivotOriginXPercent: (atlas.pivot.x / atlas.frameWidth) * 100,
    pivotOriginYPercent: (atlas.pivot.y / atlas.frameHeight) * 100,
    pivotLocalX: atlas.pivot.x * scaleX,
    pivotLocalY: atlas.pivot.y * scaleY,
  };
}
