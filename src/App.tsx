import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CommentaryDirector,
  type ActiveCommentatorCue,
} from './commentary/commentaryDirector';
import {
  DEFAULT_COMMENTATOR_MANIFEST,
  loadCommentatorsManifest,
  type CommentatorsManifest,
} from './commentary/commentatorManifest';
import { CommentatorOverlay } from './components/CommentatorOverlay';
import { MatchHud, type TouchControlCallbacks } from './components/MatchHud';
import { PrivateRoomModal } from './components/PrivateRoomModal';
import { ResultOverlay, TitleOverlay } from './components/TitleAndResultOverlays';
import { StadiumAudio } from './game/audio';
import { MatchEngine, createEmptyInput } from './game/engine';
import { PrivateRoomClient, getDefaultWsUrl } from './game/netClient';
import { TUNING, type FactionId } from './game/tuning';
import { TesseractScene } from './game/three/TesseractScene';
import type {
  ConnectionStatus,
  GameEvent,
  ManagerInput,
  MatchSnapshot,
  RoomStatePayload,
} from './game/types';

type ScreenMode = 'title' | 'quick_play' | 'private_lobby' | 'private_match';

function detectTouchDevice(): boolean {
  if (typeof window === 'undefined') return false;
  return 'ontouchstart' in window || navigator.maxTouchPoints > 0;
}

export default function App() {
  const canvasMountRef = useRef<HTMLDivElement | null>(null);
  const sceneRef = useRef<TesseractScene | null>(null);
  const engineRef = useRef<MatchEngine>(new MatchEngine({ humanFactions: [] }));
  const audioRef = useRef<StadiumAudio>(new StadiumAudio());
  const netClientRef = useRef<PrivateRoomClient | null>(null);

  const [screenMode, setScreenMode] = useState<ScreenMode>('title');
  const screenModeRef = useRef<ScreenMode>('title');
  const [selectedFaction, setSelectedFaction] = useState<FactionId>('rock');
  const localFactionRef = useRef<FactionId>('rock');
  const [muted, setMuted] = useState(false);
  const [commentaryEnabled, setCommentaryEnabled] = useState<boolean>(() => {
    if (typeof window === 'undefined') return true;
    try {
      const saved = window.localStorage.getItem('tesseract_commentary_enabled');
      return saved === null ? true : saved !== 'false';
    } catch {
      return true;
    }
  });
  const commentaryEnabledRef = useRef<boolean>(commentaryEnabled);
  const [commentatorManifest, setCommentatorManifest] = useState<CommentatorsManifest>(
    DEFAULT_COMMENTATOR_MANIFEST,
  );
  const commentaryDirectorRef = useRef<CommentaryDirector>(
    new CommentaryDirector(DEFAULT_COMMENTATOR_MANIFEST),
  );
  const [activeCommentatorCue, setActiveCommentatorCue] =
    useState<ActiveCommentatorCue | null>(null);
  const [commentaryNowMs, setCommentaryNowMs] = useState<number>(() =>
    typeof performance !== 'undefined' ? performance.now() : 0,
  );
  const [showTouchControls, setShowTouchControls] = useState<boolean>(() => detectTouchDevice());

  const [hudSnapshot, setHudSnapshot] = useState<MatchSnapshot>(() =>
    engineRef.current.getSnapshot(false),
  );
  const latestOnlineSnapRef = useRef<MatchSnapshot | null>(null);
  const onlineEventDedupRef = useRef<{ lastTick: number; seenIds: Set<number> }>({
    lastTick: -1,
    seenIds: new Set<number>(),
  });

  const [caption, setCaption] = useState<string | null>(null);
  const [captionFaction, setCaptionFaction] = useState<FactionId | null>(null);
  const captionTimerRef = useRef<number | null>(null);

  // Private Room state
  const [serverUrl, setServerUrl] = useState<string>(() => getDefaultWsUrl());
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>('disconnected');
  const [statusDetail, setStatusDetail] = useState<string>('Not connected');
  const [netError, setNetError] = useState<string | null>(null);
  const [clientId, setClientId] = useState<string | null>(null);
  const [roomState, setRoomState] = useState<RoomStatePayload | null>(null);
  const roomCodeRef = useRef<string | null>(null);

  // Live combined keyboard + multi-touch input state
  const keysDownRef = useRef<Set<string>>(new Set());
  const touchMoveRef = useRef<{ x: number; z: number }>({ x: 0, z: 0 });
  const touchAction2DownRef = useRef<boolean>(false);
  const edgeAction1Ref = useRef<boolean>(false);
  const edgeSwitchRef = useRef<boolean>(false);

  const showAnnouncementCaption = useCallback((text: string, faction: FactionId | null, ms = 2600) => {
    setCaption(text);
    setCaptionFaction(faction);
    if (captionTimerRef.current !== null) {
      window.clearTimeout(captionTimerRef.current);
    }
    captionTimerRef.current = window.setTimeout(() => {
      setCaption(null);
      setCaptionFaction(null);
    }, ms);
  }, []);

  const syncCommentaryCueState = useCallback((cue: ActiveCommentatorCue | null, nowMs: number) => {
    setActiveCommentatorCue((prev) => {
      if (prev === cue) return prev;
      if (prev && cue && prev.id === cue.id && prev.plan.totalDurationMs === cue.plan.totalDurationMs) {
        return prev;
      }
      return cue;
    });
    if (cue) {
      setCommentaryNowMs(nowMs);
    }
  }, []);

  const clearCommentaryState = useCallback((reasonKey: string) => {
    commentaryDirectorRef.current.reset(reasonKey);
    onlineEventDedupRef.current = { lastTick: -1, seenIds: new Set<number>() };
    setActiveCommentatorCue(null);
  }, []);

  // Load commentators.json manifest on mount & sync initial enabled flag
  useEffect(() => {
    commentaryDirectorRef.current.setEnabled(commentaryEnabledRef.current);
    let mounted = true;
    void loadCommentatorsManifest().then((m) => {
      if (!mounted) return;
      setCommentatorManifest(m);
      commentaryDirectorRef.current.setManifest(m);
    });
    return () => {
      mounted = false;
    };
  }, []);

  // Smooth sprite-frame ticker strictly while a commentator pop-up is on screen
  useEffect(() => {
    if (!activeCommentatorCue) return;
    let active = true;
    let rafId = 0;

    const stepClock = () => {
      if (!active) return;
      const now = performance.now();
      const current = commentaryDirectorRef.current.tick(now);
      setCommentaryNowMs(now);
      if (!current || current.id !== activeCommentatorCue.id) {
        setActiveCommentatorCue(current);
      }
      if (current) {
        rafId = requestAnimationFrame(stepClock);
      }
    };

    rafId = requestAnimationFrame(stepClock);
    return () => {
      active = false;
      cancelAnimationFrame(rafId);
    };
  }, [activeCommentatorCue]);

  const handleGameEvents = useCallback(
    (events: GameEvent[]) => {
      if (events.length === 0) return;
      sceneRef.current?.processVisualEvents(events);
      for (const ev of events) {
        const isWelcome = ev.kind === 'announcement' && ev.label === 'Welcome to the Tesseract';
        audioRef.current.playEvent(
          ev,
          isWelcome
            ? () => commentaryDirectorRef.current.notifyWelcomeSpeechEnded(performance.now())
            : undefined,
        );
        if (ev.label) {
          if (isWelcome && commentaryEnabledRef.current) {
            continue;
          }
          const duration = ev.kind === 'announcement' || ev.kind === 'goal' ? 3000 : 2000;
          showAnnouncementCaption(ev.label, ev.faction ?? null, duration);
        }
      }
    },
    [showAnnouncementCaption],
  );

  const buildCurrentInput = useCallback((): ManagerInput => {
    const keys = keysDownRef.current;
    let kx = 0;
    let kz = 0;
    if (keys.has('KeyA') || keys.has('ArrowLeft')) kx -= 1;
    if (keys.has('KeyD') || keys.has('ArrowRight')) kx += 1;
    if (keys.has('KeyW') || keys.has('ArrowUp')) kz -= 1;
    if (keys.has('KeyS') || keys.has('ArrowDown')) kz += 1;

    const kMag = Math.hypot(kx, kz);
    if (kMag > 1) {
      kx /= kMag;
      kz /= kMag;
    }

    const tx = touchMoveRef.current.x;
    const tz = touchMoveRef.current.z;
    const moveX = Math.hypot(tx, tz) > 0.08 ? tx : kx;
    const moveZ = Math.hypot(tx, tz) > 0.08 ? tz : kz;

    const action1Pressed = edgeAction1Ref.current;
    const switchPressed = edgeSwitchRef.current;
    edgeAction1Ref.current = false;
    edgeSwitchRef.current = false;

    const action2Down = keys.has('KeyK') || touchAction2DownRef.current;

    return {
      moveX,
      moveZ,
      action1Pressed,
      action2Down,
      switchPressed,
    };
  }, []);

  // Keyboard Listeners (WASD, Arrows, J, K, Q)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // Do not hijack typing inside Private Room inputs
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;

      if (
        ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)
      ) {
        e.preventDefault();
      }
      if (!e.repeat) {
        if (e.code === 'KeyJ') edgeAction1Ref.current = true;
        if (e.code === 'KeyQ') edgeSwitchRef.current = true;
      }
      keysDownRef.current.add(e.code);
    };

    const onKeyUp = (e: KeyboardEvent) => {
      keysDownRef.current.delete(e.code);
    };

    const onBlur = () => {
      keysDownRef.current.clear();
      touchMoveRef.current = { x: 0, z: 0 };
      touchAction2DownRef.current = false;
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, []);

  // Stable Three.js WebGL Mount & Software-WebGL Paced Simulation Loop
  useEffect(() => {
    const mount = canvasMountRef.current;
    if (!mount) return;

    const scene = new TesseractScene(mount);
    sceneRef.current = scene;
    scene.resize();

    const onResize = () => scene.resize();
    window.addEventListener('resize', onResize);

    let active = true;
    let frameHandle = 0;
    let lastTime = performance.now();
    let accumulator = 0;
    let hudSyncAccum = 0;
    let netSendAccum = 0;

    function scheduleNextSoftwareFrame(cb: () => void) {
      const gl = scene.getGlContext();
      if (!gl || typeof gl.fenceSync !== 'function') {
        frameHandle = window.setTimeout(cb, 80);
        return;
      }
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      const poll = () => {
        if (!active) {
          if (sync) gl.deleteSync(sync);
          return;
        }
        const state = sync ? gl.getSyncParameter(sync, gl.SYNC_STATUS) : gl.SIGNALED;
        if (state === gl.UNSIGNALED) {
          frameHandle = window.setTimeout(poll, 5);
        } else {
          if (sync) gl.deleteSync(sync);
          frameHandle = window.setTimeout(cb, 80);
        }
      };
      frameHandle = window.setTimeout(poll, 5);
    }

    const tick = () => {
      if (!active) return;
      const now = performance.now();
      const dt = Math.min(0.1, Math.max(0.001, (now - lastTime) / 1000));
      lastTime = now;

      const mode = screenModeRef.current;

      if (mode === 'private_match') {
        // Stream local inputs to authoritative WebSocket server
        netSendAccum += dt;
        const inp = buildCurrentInput();
        if (inp.action1Pressed || inp.switchPressed || netSendAccum >= 1 / 30) {
          netSendAccum = 0;
          netClientRef.current?.sendInput(inp);
        }

        const onlineSnap = latestOnlineSnapRef.current;
        if (onlineSnap) {
          scene.syncAndRender(onlineSnap, localFactionRef.current, dt);
        }
        const cue = commentaryDirectorRef.current.tick(now);
        syncCommentaryCueState(cue, now);
      } else {
        // Local simulation: live AI showcase behind Title/Lobby, or interactive Quick Play
        accumulator += dt;
        const maxSteps = 5;
        let steps = 0;
        while (accumulator >= TUNING.FIXED_DT && steps < maxSteps) {
          const inputs: Partial<Record<FactionId, ManagerInput>> = {};
          if (mode === 'quick_play') {
            inputs[localFactionRef.current] = buildCurrentInput();
          }
          engineRef.current.step(TUNING.FIXED_DT, inputs);

          // In background title attract mode, loop match silently if clock expires
          if (mode !== 'quick_play' && engineRef.current.phase === 'finished') {
            engineRef.current.resetMatch([]);
          }

          accumulator -= TUNING.FIXED_DT;
          steps++;
        }

        const events = engineRef.current.consumeEvents();
        const snap = engineRef.current.getSnapshot(false);
        if (mode === 'quick_play') {
          handleGameEvents(events);
          const cue = commentaryDirectorRef.current.ingestSnapshot(
            snap,
            events,
            now,
            'quick_play',
          );
          syncCommentaryCueState(cue, now);
        } else {
          scene.processVisualEvents(events);
        }

        scene.syncAndRender(
          snap,
          mode === 'quick_play' ? localFactionRef.current : null,
          dt,
        );

        hudSyncAccum += dt;
        if (mode === 'quick_play' && (hudSyncAccum >= 0.05 || events.length > 0)) {
          hudSyncAccum = 0;
          setHudSnapshot(snap);
        }
      }

      if (scene.isSoftwareGl) {
        scheduleNextSoftwareFrame(tick);
      } else {
        frameHandle = requestAnimationFrame(tick);
      }
    };

    frameHandle = requestAnimationFrame(tick);

    return () => {
      active = false;
      cancelAnimationFrame(frameHandle);
      window.clearTimeout(frameHandle);
      window.removeEventListener('resize', onResize);
      scene.dispose();
      sceneRef.current = null;
    };
  }, [buildCurrentInput, handleGameEvents, syncCommentaryCueState]);

  // Clean up WebSocket on unmount
  useEffect(() => {
    return () => {
      netClientRef.current?.disconnect();
    };
  }, []);

  const ensureNetClient = useCallback(
    (urlToUse?: string) => {
      if (!netClientRef.current) {
        netClientRef.current = new PrivateRoomClient(
          {
            onStatus: (status, detail) => {
              setConnectionStatus(status);
              setStatusDetail(detail ?? status);
            },
            onWelcome: (id) => {
              setClientId(id);
              setNetError(null);
            },
            onRoomState: (room) => {
              setRoomState(room);
              roomCodeRef.current = room.code;
              setNetError(null);
              const myId = netClientRef.current?.clientId;
              const mine = room.players.find((p) => p.clientId === myId);
              if (mine?.faction) {
                localFactionRef.current = mine.faction;
                setSelectedFaction(mine.faction);
              }
              if (room.started && screenModeRef.current !== 'private_match') {
                clearCommentaryState(`room:${room.code}`);
                screenModeRef.current = 'private_match';
                setScreenMode('private_match');
              }
            },
            onMatchSnapshot: (snap) => {
              const now = performance.now();
              const dedup = onlineEventDedupRef.current;
              if (dedup.lastTick >= 0 && snap.tick < dedup.lastTick) {
                dedup.seenIds.clear();
              }
              dedup.lastTick = snap.tick;

              latestOnlineSnapRef.current = snap;
              setHudSnapshot(snap);

              const rawEvents = snap.events ?? [];
              const unseenEvents: GameEvent[] = [];
              for (const ev of rawEvents) {
                if (!dedup.seenIds.has(ev.id)) {
                  dedup.seenIds.add(ev.id);
                  unseenEvents.push(ev);
                }
              }
              if (unseenEvents.length > 0) {
                handleGameEvents(unseenEvents);
              }
              const cue = commentaryDirectorRef.current.ingestSnapshot(
                snap,
                rawEvents,
                now,
                `room:${roomCodeRef.current ?? 'online'}`,
              );
              syncCommentaryCueState(cue, now);
            },
            onError: (msg) => {
              setNetError(msg);
            },
          },
          urlToUse ?? serverUrl,
        );
      }
      netClientRef.current.connect(urlToUse ?? serverUrl);
    },
    [clearCommentaryState, handleGameEvents, serverUrl, syncCommentaryCueState],
  );

  const handleStartQuickPlay = useCallback(() => {
    audioRef.current.unlock();
    localFactionRef.current = selectedFaction;
    clearCommentaryState('quick_play');
    setCaption(null);
    engineRef.current.resetMatch([selectedFaction]);
    const initEvents = engineRef.current.consumeEvents();
    const initSnap = engineRef.current.getSnapshot(false);
    const now = performance.now();
    handleGameEvents(initEvents);
    const cue = commentaryDirectorRef.current.ingestSnapshot(
      initSnap,
      initEvents,
      now,
      'quick_play',
    );
    syncCommentaryCueState(cue, now);
    setHudSnapshot(initSnap);
    screenModeRef.current = 'quick_play';
    setScreenMode('quick_play');
  }, [clearCommentaryState, handleGameEvents, selectedFaction, syncCommentaryCueState]);

  const handleRematch = useCallback(() => {
    audioRef.current.unlock();
    setCaption(null);
    if (screenModeRef.current === 'private_match') {
      clearCommentaryState(`room:${roomCodeRef.current ?? 'online'}`);
      netClientRef.current?.requestRematch();
      return;
    }
    clearCommentaryState('quick_play_rematch');
    engineRef.current.resetMatch([localFactionRef.current]);
    const initEvents = engineRef.current.consumeEvents();
    const initSnap = engineRef.current.getSnapshot(false);
    const now = performance.now();
    handleGameEvents(initEvents);
    const cue = commentaryDirectorRef.current.ingestSnapshot(
      initSnap,
      initEvents,
      now,
      'quick_play',
    );
    syncCommentaryCueState(cue, now);
    setHudSnapshot(initSnap);
  }, [clearCommentaryState, handleGameEvents, syncCommentaryCueState]);

  const handleExitToTitle = useCallback(() => {
    if (screenModeRef.current === 'private_match') {
      netClientRef.current?.leaveRoom();
      netClientRef.current?.disconnect();
      setRoomState(null);
      roomCodeRef.current = null;
      latestOnlineSnapRef.current = null;
    }
    clearCommentaryState('exit_title');
    engineRef.current.resetMatch([]);
    screenModeRef.current = 'title';
    setScreenMode('title');
    setCaption(null);
  }, [clearCommentaryState]);

  const handleOpenPrivateRoom = useCallback(() => {
    audioRef.current.unlock();
    clearCommentaryState('open_private_lobby');
    setNetError(null);
    screenModeRef.current = 'private_lobby';
    setScreenMode('private_lobby');
    ensureNetClient(serverUrl);
  }, [clearCommentaryState, ensureNetClient, serverUrl]);

  const handleToggleMute = useCallback(() => {
    setMuted((prev) => {
      const next = !prev;
      audioRef.current.setMuted(next);
      return next;
    });
  }, []);

  const handleToggleCommentary = useCallback(() => {
    setCommentaryEnabled((prev) => {
      const next = !prev;
      commentaryEnabledRef.current = next;
      commentaryDirectorRef.current.setEnabled(next);
      if (!next) {
        setActiveCommentatorCue(null);
      }
      try {
        window.localStorage.setItem('tesseract_commentary_enabled', String(next));
      } catch {
        // ignore storage restrictions
      }
      return next;
    });
  }, []);

  const touchCallbacks: TouchControlCallbacks = {
    onMoveChange: (x, z) => {
      touchMoveRef.current = { x, z };
    },
    onAction1Press: () => {
      audioRef.current.unlock();
      edgeAction1Ref.current = true;
    },
    onAction2Change: (down) => {
      audioRef.current.unlock();
      touchAction2DownRef.current = down;
    },
    onSwitchPress: () => {
      audioRef.current.unlock();
      edgeSwitchRef.current = true;
    },
  };

  // Expose read-only state hook for verification
  useEffect(() => {
    (window as unknown as Record<string, unknown>).__TESSERACT__ = {
      getSnapshot: () =>
        screenModeRef.current === 'private_match'
          ? latestOnlineSnapRef.current
          : engineRef.current.getSnapshot(false),
      getEngine: () => engineRef.current,
      getMode: () => screenModeRef.current,
      getCommentaryDirector: () => commentaryDirectorRef.current,
      createEmptyInput,
    };
  }, []);

  const isInMatch = screenMode === 'quick_play' || screenMode === 'private_match';

  return (
    <div className="relative w-screen h-screen overflow-hidden bg-[#0b1017]">
      {/* Dedicated isolated WebGL 3D Canvas Container */}
      <div ref={canvasMountRef} className="absolute inset-0 w-full h-full" />

      {/* Title Screen Overlay */}
      {screenMode === 'title' && (
        <TitleOverlay
          selectedFaction={selectedFaction}
          onSelectFaction={(f) => {
            setSelectedFaction(f);
            localFactionRef.current = f;
          }}
          onStartQuickPlay={handleStartQuickPlay}
          onOpenPrivateRoom={handleOpenPrivateRoom}
          muted={muted}
          onToggleMute={handleToggleMute}
        />
      )}

      {/* Private Room Lobby Modal */}
      {screenMode === 'private_lobby' && (
        <PrivateRoomModal
          serverUrl={serverUrl}
          onServerUrlChange={setServerUrl}
          connectionStatus={connectionStatus}
          statusDetail={statusDetail}
          errorMessage={netError}
          clientId={clientId}
          room={roomState}
          onReconnect={(url) => ensureNetClient(url)}
          onCreateRoom={(name) => netClientRef.current?.createRoom(name)}
          onJoinRoom={(code, name) => netClientRef.current?.joinRoom(code, name)}
          onLeaveRoom={() => {
            netClientRef.current?.leaveRoom();
            setRoomState(null);
            roomCodeRef.current = null;
            clearCommentaryState('leave_room');
          }}
          onPickFaction={(f) => netClientRef.current?.pickFaction(f)}
          onToggleReady={() => netClientRef.current?.toggleReady()}
          onCloseToQuickPlay={() => {
            netClientRef.current?.disconnect();
            setRoomState(null);
            roomCodeRef.current = null;
            clearCommentaryState('close_lobby');
            screenModeRef.current = 'title';
            setScreenMode('title');
          }}
        />
      )}

      {/* Live Match HUD */}
      {isInMatch && (
        <MatchHud
          snapshot={hudSnapshot}
          localFaction={selectedFaction}
          caption={caption}
          captionFaction={captionFaction}
          muted={muted}
          onToggleMute={handleToggleMute}
          commentaryEnabled={commentaryEnabled}
          onToggleCommentary={handleToggleCommentary}
          onExitToTitle={handleExitToTitle}
          showTouchControls={showTouchControls}
          onToggleTouchControls={() => setShowTouchControls((v) => !v)}
          isOnline={screenMode === 'private_match'}
          connectionStatus={connectionStatus}
          roomCode={roomState?.code ?? null}
          touchCallbacks={touchCallbacks}
        />
      )}

      {/* Non-Interactive 2D Claymation Commentator Pop-Up Overlay */}
      {isInMatch && commentaryEnabled && (
        <CommentatorOverlay
          cue={activeCommentatorCue}
          manifest={commentatorManifest}
          showTouchControls={showTouchControls}
          nowMs={commentaryNowMs}
        />
      )}

      {/* Full-Time Match Result & Rematch Overlay */}
      {isInMatch && hudSnapshot.phase === 'finished' && (
        <ResultOverlay
          snapshot={hudSnapshot}
          localFaction={selectedFaction}
          onRematch={handleRematch}
          onExitToTitle={handleExitToTitle}
        />
      )}
    </div>
  );
}
