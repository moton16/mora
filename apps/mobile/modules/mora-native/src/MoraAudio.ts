import { requireOptionalNativeModule } from 'expo-modules-core';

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

  async playClip(uri: string): Promise<boolean> {
    if (!nativeAudio) return false;
    return nativeAudio.playClip(uri);
  },

  async stopClip(): Promise<boolean> {
    if (!nativeAudio) return false;
    return nativeAudio.stopClip();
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
