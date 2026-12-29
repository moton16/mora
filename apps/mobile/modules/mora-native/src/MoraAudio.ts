import { requireOptionalNativeModule } from 'expo-modules-core';

export type UiSoundCue = 'tap' | 'soft' | 'correct' | 'wrong' | 'complete';
export type HapticKind = 'tap' | 'select' | 'positive' | 'neutral' | 'negative' | 'complete';

export interface WalkmanTrackInput {
  wordId: string;
  wordUri: string;
  exampleUri?: string | null;
  title: string;
  subtitle: string;
}

export interface WalkmanConfigInput {
  pauseAfterWordMs?: number;
  pauseAfterItemMs?: number;
  repeatAll?: boolean;
}

export interface InstalledMpackInfo {
  packId: string;
  entryCount: number;
  payloadSize: number;
  fileSize: number;
}

interface MoraAudioNativeModule {
  playClip(uri: string): Promise<boolean>;
  stopClip(): Promise<boolean>;
  playUiSound?(cue: UiSoundCue): void;
  triggerHaptic?(kind: HapticKind): void;
  startWalkman(tracks: WalkmanTrackInput[], config: WalkmanConfigInput): Promise<boolean>;
  pauseWalkman(): Promise<boolean>;
  resumeWalkman(): Promise<boolean>;
  stopWalkman(): Promise<boolean>;
  nextTrack(): Promise<boolean>;
  previousTrack(): Promise<boolean>;
  listInstalledPacks(): Promise<InstalledMpackInfo[]>;
}

const nativeAudio = requireOptionalNativeModule<MoraAudioNativeModule>('MoraAudio');

export const MoraAudio = {
  isNativeAvailable: nativeAudio !== null,
  isUiFeedbackNativeAvailable:
    typeof nativeAudio?.playUiSound === 'function' &&
    typeof nativeAudio?.triggerHaptic === 'function',

  async playClip(uri: string): Promise<boolean> {
    if (!nativeAudio) return false;
    return nativeAudio.playClip(uri);
  },

  async stopClip(): Promise<boolean> {
    if (!nativeAudio) return false;
    return nativeAudio.stopClip();
  },

  playUiSound(cue: UiSoundCue): void {
    try {
      if (typeof nativeAudio?.playUiSound === 'function') {
        nativeAudio.playUiSound(cue);
      }
    } catch {
      // Graceful no-op on older Dev Client APK builds without playUiSound
    }
  },

  triggerHaptic(kind: HapticKind): void {
    try {
      if (typeof nativeAudio?.triggerHaptic === 'function') {
        nativeAudio.triggerHaptic(kind);
      }
    } catch {
      // Graceful no-op on older Dev Client APK builds without triggerHaptic
    }
  },

  async startWalkman(
    tracks: WalkmanTrackInput[],
    config: WalkmanConfigInput = {},
  ): Promise<boolean> {
    if (!nativeAudio) return false;
    return nativeAudio.startWalkman(tracks, config);
  },

  async pauseWalkman(): Promise<boolean> {
    if (!nativeAudio) return false;
    return nativeAudio.pauseWalkman();
  },

  async resumeWalkman(): Promise<boolean> {
    if (!nativeAudio) return false;
    return nativeAudio.resumeWalkman();
  },

  async stopWalkman(): Promise<boolean> {
    if (!nativeAudio) return false;
    return nativeAudio.stopWalkman();
  },

  async nextTrack(): Promise<boolean> {
    if (!nativeAudio) return false;
    return nativeAudio.nextTrack();
  },

  async previousTrack(): Promise<boolean> {
    if (!nativeAudio) return false;
    return nativeAudio.previousTrack();
  },

  async listInstalledPacks(): Promise<InstalledMpackInfo[]> {
    if (!nativeAudio) return [];
    return nativeAudio.listInstalledPacks();
  },
};
