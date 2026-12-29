import { MoraAudio } from '../../modules/mora-native/src/index.ts';
import { useMobileStudyStore } from '../store/useMobileStudyStore.ts';
import { dispatchFeedbackEvent, type FeedbackEvent } from './feedbackCore.ts';

export {
  DEFAULT_MOBILE_FEEDBACK_PREFS,
  dispatchFeedbackEvent,
  type FeedbackEvent,
  type MobileFeedbackPrefs,
  makeSoftTint,
  parseMobileFeedbackPrefs,
} from './feedbackCore.ts';

const nativeSink = {
  playUiSound: (cue: Parameters<typeof MoraAudio.playUiSound>[0]) => MoraAudio.playUiSound(cue),
  triggerHaptic: (kind: Parameters<typeof MoraAudio.triggerHaptic>[0]) =>
    MoraAudio.triggerHaptic(kind),
};

/**
 * Imperative mobile sensory feedback trigger (zero audio-focus conflict on Android).
 */
export function triggerMobileFeedback(event: FeedbackEvent): void {
  const { soundEffectsEnabled, hapticsEnabled } = useMobileStudyStore.getState();
  dispatchFeedbackEvent(event, { soundEffectsEnabled, hapticsEnabled }, nativeSink);
}
