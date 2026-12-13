import type { GameEvent } from './types';

/**
 * Procedural Web Audio synthesizer & captioned stadium announcer.
 * Zero external audio assets; respects mute strictly and never blocks match start
 * if Web Audio or speechSynthesis is unavailable.
 */
export class StadiumAudio {
  private ctx: AudioContext | null = null;
  public muted = false;

  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (muted && typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore if speech synthesis unavailable
      }
    }
  }

  public unlock(): void {
    if (this.muted || typeof window === 'undefined') return;
    try {
      if (!this.ctx) {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (AudioCtx) {
          this.ctx = new AudioCtx();
        }
      }
      if (this.ctx && this.ctx.state === 'suspended') {
        void this.ctx.resume();
      }
    } catch {
      // Audio unavailable
    }
  }

  public announceWelcome(onSpeechEnd?: () => void): void {
    if (this.muted) return;
    this.unlock();
    this.playStadiumFanfare();

    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
        const utter = new SpeechSynthesisUtterance('Welcome to the Tesseract');
        utter.rate = 0.96;
        utter.pitch = 0.88;
        utter.volume = 0.95;
        if (onSpeechEnd) {
          utter.onend = () => onSpeechEnd();
          utter.onerror = () => onSpeechEnd();
        }
        window.speechSynthesis.speak(utter);
      } catch {
        // Speech playback unavailable; match proceeds cleanly with caption
      }
    }
  }

  private playTone(
    freqStart: number,
    freqEnd: number,
    duration: number,
    type: OscillatorType,
    gainPeak: number,
    delay = 0,
  ): void {
    if (this.muted || !this.ctx) return;
    try {
      const now = this.ctx.currentTime + delay;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freqStart, now);
      if (freqEnd !== freqStart) {
        osc.frequency.exponentialRampToValueAtTime(Math.max(20, freqEnd), now + duration);
      }
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(gainPeak, now + Math.min(0.02, duration * 0.25));
      gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
      osc.connect(gain);
      gain.connect(this.ctx.destination);
      osc.start(now);
      osc.stop(now + duration + 0.02);
    } catch {
      // ignore audio glitches
    }
  }

  private playStadiumFanfare(): void {
    this.playTone(261.6, 261.6, 0.55, 'triangle', 0.09, 0.0);
    this.playTone(392.0, 392.0, 0.55, 'triangle', 0.08, 0.07);
    this.playTone(523.2, 523.2, 0.72, 'sine', 0.09, 0.14);
  }

  public playEvent(ev: GameEvent, onWelcomeSpeechEnd?: () => void): void {
    if (this.muted) return;
    this.unlock();

    switch (ev.kind) {
      case 'pass':
        this.playTone(210, 110, 0.1, 'triangle', 0.12);
        break;
      case 'shot':
        this.playTone(170, 58, 0.18, 'sawtooth', 0.16);
        this.playTone(320, 140, 0.12, 'triangle', 0.09);
        break;
      case 'poke':
        this.playTone(420, 260, 0.08, 'square', 0.07);
        break;
      case 'wall_bank':
        this.playTone(520, 340, 0.11, 'sine', 0.1);
        break;
      case 'sig_ready':
        this.playTone(587.3, 880, 0.11, 'sine', 0.09);
        break;
      case 'sig_cancel':
        // Distinct low double-drop cue when target is missing or lost
        this.playTone(310, 190, 0.09, 'triangle', 0.08);
        this.playTone(190, 120, 0.1, 'triangle', 0.07, 0.07);
        break;
      case 'sig_trigger':
        if (ev.actionType === 'shoulder_drive') {
          this.playTone(190, 95, 0.18, 'sawtooth', 0.14);
        } else if (ev.actionType === 'brace') {
          this.playTone(135, 62, 0.24, 'triangle', 0.18);
        } else if (ev.actionType === 'paper_wrap') {
          this.playTone(440, 580, 0.14, 'sine', 0.1);
        } else if (ev.actionType === 'fold_wrap') {
          this.playTone(340, 720, 0.18, 'sine', 0.12);
        } else if (ev.actionType === 'cut_lane') {
          this.playTone(920, 480, 0.14, 'triangle', 0.12);
        } else if (ev.actionType === 'cross_cut') {
          this.playTone(760, 290, 0.17, 'sawtooth', 0.12);
        }
        break;
      case 'whiff':
        this.playTone(220, 120, 0.12, 'sine', 0.06);
        break;
      case 'clash_uncontested':
        this.playTone(180, 75, 0.16, 'triangle', 0.15);
        break;
      case 'clash_pressure':
        // Crisp football bump/strip thump (distinct from reversal gong)
        this.playTone(240, 110, 0.18, 'triangle', 0.15);
        this.playTone(480, 340, 0.12, 'sine', 0.09, 0.03);
        break;
      case 'clash_intercept':
        // Clean metallic lane-cut interception snap
        this.playTone(587.3, 987.7, 0.16, 'triangle', 0.14);
        this.playTone(880, 1174.6, 0.14, 'sine', 0.09, 0.05);
        break;
      case 'clash_rps':
        this.playTone(150, 55, 0.26, 'sawtooth', 0.16);
        this.playTone(440, 660, 0.22, 'triangle', 0.12, 0.04);
        break;
      case 'clash_reversal':
        this.playTone(120, 48, 0.34, 'sawtooth', 0.18);
        this.playTone(523.2, 783.9, 0.28, 'triangle', 0.14, 0.03);
        this.playTone(1046.5, 1046.5, 0.22, 'sine', 0.08, 0.07);
        break;
      case 'clash_trade':
        this.playTone(290, 160, 0.2, 'square', 0.1);
        this.playTone(310, 180, 0.2, 'square', 0.08, 0.03);
        break;
      case 'goal':
        this.playTone(261.6, 261.6, 0.25, 'sawtooth', 0.13, 0);
        this.playTone(329.6, 329.6, 0.25, 'sawtooth', 0.13, 0.08);
        this.playTone(392.0, 392.0, 0.35, 'sawtooth', 0.14, 0.16);
        this.playTone(523.2, 523.2, 0.55, 'triangle', 0.16, 0.24);
        break;
      case 'announcement':
        if (ev.label === 'Welcome to the Tesseract') {
          this.announceWelcome(onWelcomeSpeechEnd);
        }
        break;
    }
  }
}
