import type { AppPreferences } from './appPreferences';
import { DEFAULT_APP_PREFERENCES } from './appPreferences';

export type SoundEffectEvent =
  | 'countdown'
  | 'round_start'
  | 'round_end'
  | 'submission'
  | 'judging'
  | 'score_reveal'
  | 'winner_celebration';

interface ToneStep {
  readonly freq: number;
  readonly durationSec: number;
  readonly type?: OscillatorType;
  readonly offsetSec?: number;
}

const SFX_PATTERNS: Record<SoundEffectEvent, ReadonlyArray<ToneStep>> = {
  countdown: [{ freq: 523.25, durationSec: 0.08, type: 'square' }],
  round_start: [
    { freq: 523.25, durationSec: 0.09, type: 'triangle', offsetSec: 0 },
    { freq: 659.25, durationSec: 0.09, type: 'triangle', offsetSec: 0.08 },
    { freq: 783.99, durationSec: 0.14, type: 'triangle', offsetSec: 0.16 },
  ],
  round_end: [
    { freq: 587.33, durationSec: 0.1, type: 'triangle', offsetSec: 0 },
    { freq: 440, durationSec: 0.18, type: 'triangle', offsetSec: 0.1 },
  ],
  submission: [
    { freq: 659.25, durationSec: 0.08, type: 'sine', offsetSec: 0 },
    { freq: 880, durationSec: 0.12, type: 'sine', offsetSec: 0.07 },
  ],
  judging: [
    { freq: 392, durationSec: 0.09, type: 'sine', offsetSec: 0 },
    { freq: 493.88, durationSec: 0.11, type: 'sine', offsetSec: 0.09 },
  ],
  score_reveal: [
    { freq: 523.25, durationSec: 0.08, type: 'triangle', offsetSec: 0 },
    { freq: 659.25, durationSec: 0.08, type: 'triangle', offsetSec: 0.07 },
    { freq: 1046.5, durationSec: 0.16, type: 'triangle', offsetSec: 0.14 },
  ],
  winner_celebration: [
    { freq: 523.25, durationSec: 0.1, type: 'triangle', offsetSec: 0 },
    { freq: 659.25, durationSec: 0.1, type: 'triangle', offsetSec: 0.09 },
    { freq: 783.99, durationSec: 0.1, type: 'triangle', offsetSec: 0.18 },
    { freq: 1046.5, durationSec: 0.24, type: 'triangle', offsetSec: 0.27 },
  ],
};

// Lightweight 8-step arcade chiptune loop (C-major pentatonic)
const MUSIC_NOTES_HZ = [261.63, 329.63, 392, 523.25, 392, 329.63, 293.66, 392];
const MUSIC_STEP_MS = 280;
const SFX_COOLDOWN_MS = 120;
const MAX_DEDUPE_KEYS = 200;

export interface AudioGainLike {
  gain: { value: number };
  connect: (destination: unknown) => void;
}

export interface AudioOscillatorLike {
  type: OscillatorType;
  frequency: { value: number };
  connect: (destination: unknown) => void;
  start: (when?: number) => void;
  stop: (when?: number) => void;
  disconnect?: () => void;
}

export interface AudioContextLike {
  state: 'suspended' | 'running' | 'closed';
  currentTime: number;
  destination: unknown;
  resume: () => Promise<void>;
  close?: () => Promise<void>;
  createGain: () => AudioGainLike;
  createOscillator: () => AudioOscillatorLike;
}

export interface AudioManagerOptions {
  createAudioContext?: () => AudioContextLike | null;
  now?: () => number;
}

function defaultCreateAudioContext(): AudioContextLike | null {
  if (typeof window === 'undefined') {
    return null;
  }
  const Ctor =
    (window as unknown as { AudioContext?: new () => AudioContextLike })
      .AudioContext ??
    (
      window as unknown as {
        webkitAudioContext?: new () => AudioContextLike;
      }
    ).webkitAudioContext;
  if (!Ctor) {
    return null;
  }
  try {
    return new Ctor();
  } catch {
    return null;
  }
}

/**
 * Centralized Web Audio manager for background arcade music and gameplay SFX.
 * Respects browser autoplay restrictions, deduplicates repeated events, and
 * cleans up timers and nodes on dispose.
 */
export class AudioManager {
  private readonly createAudioContext: () => AudioContextLike | null;
  private readonly now: () => number;
  private ctx: AudioContextLike | null = null;
  private musicGain: AudioGainLike | null = null;
  private sfxGain: AudioGainLike | null = null;
  private preferences: AppPreferences = { ...DEFAULT_APP_PREFERENCES };
  private hasUserInteraction = false;
  private musicTimer: ReturnType<typeof setInterval> | null = null;
  private musicStepIndex = 0;
  private isDisposed = false;
  private readonly playedDedupeKeys = new Set<string>();
  private readonly lastCueAtMs = new Map<SoundEffectEvent, number>();

  constructor(options: AudioManagerOptions = {}) {
    this.createAudioContext =
      options.createAudioContext ?? defaultCreateAudioContext;
    this.now = options.now ?? (() => Date.now());
  }

  getState() {
    return {
      isSupported: this.ctx !== null || typeof window !== 'undefined',
      hasUserInteraction: this.hasUserInteraction,
      isMusicPlaying: this.musicTimer !== null,
      preferences: this.preferences,
    };
  }

  setPreferences(next: AppPreferences): void {
    this.preferences = { ...next };
    this.syncGains();
    if (this.preferences.musicMuted || this.preferences.musicVolume <= 0) {
      this.stopMusic();
    } else if (this.hasUserInteraction && !this.isDisposed) {
      void this.startMusic();
    }
  }

  /**
   * Unlocks audio playback on a valid user gesture and starts background music
   * if music is unmuted. Never throws if autoplay or AudioContext fails.
   */
  async unlockFromGesture(): Promise<boolean> {
    if (this.isDisposed) {
      return false;
    }
    this.hasUserInteraction = true;
    const ready = await this.ensureContextReady();
    if (!ready) {
      return false;
    }
    if (!this.preferences.musicMuted && this.preferences.musicVolume > 0) {
      await this.startMusic();
    }
    return true;
  }

  async startMusic(): Promise<boolean> {
    if (
      this.isDisposed ||
      !this.hasUserInteraction ||
      this.preferences.musicMuted ||
      this.preferences.musicVolume <= 0
    ) {
      return false;
    }
    // Avoid restarting music unnecessarily across rerenders or screen transitions
    if (this.musicTimer !== null) {
      return true;
    }
    const ready = await this.ensureContextReady();
    if (!ready || !this.ctx || !this.musicGain) {
      return false;
    }

    this.musicTimer = setInterval(() => {
      if (
        this.isDisposed ||
        this.preferences.musicMuted ||
        this.preferences.musicVolume <= 0 ||
        !this.ctx ||
        !this.musicGain
      ) {
        return;
      }
      const freq =
        MUSIC_NOTES_HZ[this.musicStepIndex % MUSIC_NOTES_HZ.length] ?? 261.63;
      this.musicStepIndex = (this.musicStepIndex + 1) % MUSIC_NOTES_HZ.length;
      this.playTone(this.ctx, this.musicGain, {
        freq,
        durationSec: 0.16,
        type: 'triangle',
      });
    }, MUSIC_STEP_MS);
    this.musicTimer.unref?.();
    return true;
  }

  stopMusic(): void {
    if (this.musicTimer !== null) {
      clearInterval(this.musicTimer);
      this.musicTimer = null;
    }
  }

  async playSfx(event: SoundEffectEvent, dedupeKey?: string): Promise<boolean> {
    if (
      this.isDisposed ||
      !this.hasUserInteraction ||
      this.preferences.sfxMuted ||
      this.preferences.sfxVolume <= 0
    ) {
      return false;
    }

    if (dedupeKey) {
      if (this.playedDedupeKeys.has(dedupeKey)) {
        return false;
      }
      if (this.playedDedupeKeys.size >= MAX_DEDUPE_KEYS) {
        this.playedDedupeKeys.clear();
      }
      this.playedDedupeKeys.add(dedupeKey);
    }

    const nowMs = this.now();
    const prevMs = this.lastCueAtMs.get(event);
    if (prevMs !== undefined && nowMs - prevMs < SFX_COOLDOWN_MS) {
      return false;
    }
    this.lastCueAtMs.set(event, nowMs);

    const ready = await this.ensureContextReady();
    if (!ready || !this.ctx || !this.sfxGain) {
      return false;
    }

    for (const step of SFX_PATTERNS[event]) {
      this.playTone(this.ctx, this.sfxGain, step);
    }
    return true;
  }

  dispose(): void {
    this.isDisposed = true;
    this.stopMusic();
    this.playedDedupeKeys.clear();
    this.lastCueAtMs.clear();
    if (this.ctx && this.ctx.state !== 'closed') {
      void this.ctx.close?.().catch(() => undefined);
    }
    this.ctx = null;
    this.musicGain = null;
    this.sfxGain = null;
  }

  private async ensureContextReady(): Promise<boolean> {
    if (!this.ctx) {
      this.ctx = this.createAudioContext();
      if (!this.ctx) {
        return false;
      }
      this.musicGain = this.ctx.createGain();
      this.sfxGain = this.ctx.createGain();
      this.musicGain.connect(this.ctx.destination);
      this.sfxGain.connect(this.ctx.destination);
      this.syncGains();
    }

    if (this.ctx.state === 'suspended') {
      try {
        await this.ctx.resume();
      } catch {
        return false;
      }
    }
    return this.ctx.state === 'running';
  }

  private syncGains(): void {
    if (this.musicGain) {
      this.musicGain.gain.value = this.preferences.musicMuted
        ? 0
        : this.preferences.musicVolume * 0.18;
    }
    if (this.sfxGain) {
      this.sfxGain.gain.value = this.preferences.sfxMuted
        ? 0
        : this.preferences.sfxVolume * 0.3;
    }
  }

  private playTone(
    ctx: AudioContextLike,
    targetGain: AudioGainLike,
    step: ToneStep,
  ): void {
    try {
      const osc = ctx.createOscillator();
      osc.type = step.type ?? 'sine';
      osc.frequency.value = step.freq;
      osc.connect(targetGain);
      const startAt = ctx.currentTime + (step.offsetSec ?? 0);
      osc.start(startAt);
      osc.stop(startAt + step.durationSec);
    } catch {
      // Ignore transient Web Audio scheduling errors gracefully.
    }
  }
}

export const defaultAudioManager = new AudioManager();
