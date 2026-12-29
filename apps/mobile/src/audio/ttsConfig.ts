import * as SecureStore from 'expo-secure-store';
import {
  DEFAULT_EXTERNAL_TTS_CONFIG,
  type ExternalTtsConfig,
  type ExternalTtsProvider,
  validateExternalTtsInput,
} from './audioPipeline.ts';

export {
  DEFAULT_EXTERNAL_TTS_CONFIG,
  type ExternalTtsConfig,
  type ExternalTtsProvider,
  validateExternalTtsInput,
};

const KEY_TTS_CONFIG = 'mora_external_tts_config';
const KEY_TTS_API_KEY = 'mora_external_tts_api_key';

let cachedConfig: ExternalTtsConfig | null = null;
let cachedApiKey: string | null = null;

export async function loadExternalTtsConfig(): Promise<ExternalTtsConfig> {
  if (cachedConfig) return cachedConfig;
  let parsed: Partial<ExternalTtsConfig> = {};
  try {
    const raw = await SecureStore.getItemAsync(KEY_TTS_CONFIG);
    if (raw) parsed = JSON.parse(raw) as Partial<ExternalTtsConfig>;
  } catch {
    parsed = {};
  }

  let hasApiKey = false;
  try {
    const key = await SecureStore.getItemAsync(KEY_TTS_API_KEY);
    cachedApiKey = key ?? '';
    hasApiKey = Boolean(key && key.length > 0);
  } catch {
    cachedApiKey = '';
    hasApiKey = false;
  }

  cachedConfig = {
    provider:
      parsed.provider === 'lan_kokoro' || parsed.provider === 'azure' ? parsed.provider : 'none',
    lanBaseUrl: typeof parsed.lanBaseUrl === 'string' ? parsed.lanBaseUrl : '',
    lanVoiceUs:
      typeof parsed.lanVoiceUs === 'string' && parsed.lanVoiceUs.trim()
        ? parsed.lanVoiceUs.trim()
        : DEFAULT_EXTERNAL_TTS_CONFIG.lanVoiceUs,
    lanVoiceUk:
      typeof parsed.lanVoiceUk === 'string' && parsed.lanVoiceUk.trim()
        ? parsed.lanVoiceUk.trim()
        : DEFAULT_EXTERNAL_TTS_CONFIG.lanVoiceUk,
    azureRegion:
      typeof parsed.azureRegion === 'string' && parsed.azureRegion.trim()
        ? parsed.azureRegion.trim()
        : DEFAULT_EXTERNAL_TTS_CONFIG.azureRegion,
    azureVoiceUs:
      typeof parsed.azureVoiceUs === 'string' && parsed.azureVoiceUs.trim()
        ? parsed.azureVoiceUs.trim()
        : DEFAULT_EXTERNAL_TTS_CONFIG.azureVoiceUs,
    azureVoiceUk:
      typeof parsed.azureVoiceUk === 'string' && parsed.azureVoiceUk.trim()
        ? parsed.azureVoiceUk.trim()
        : DEFAULT_EXTERNAL_TTS_CONFIG.azureVoiceUk,
    hasApiKey,
  };
  return cachedConfig;
}

export async function getExternalTtsApiKey(): Promise<string> {
  if (cachedApiKey !== null) return cachedApiKey;
  try {
    const key = await SecureStore.getItemAsync(KEY_TTS_API_KEY);
    cachedApiKey = key ?? '';
    return cachedApiKey;
  } catch {
    cachedApiKey = '';
    return '';
  }
}

export async function saveExternalTtsConfig(input: {
  provider: ExternalTtsProvider;
  lanBaseUrl: string;
  lanVoiceUs?: string;
  lanVoiceUk?: string;
  azureRegion: string;
  azureVoiceUs?: string;
  azureVoiceUk?: string;
  apiKey?: string;
}): Promise<ExternalTtsConfig> {
  const err = validateExternalTtsInput(input);
  if (err) throw new Error(err);

  const prev = await loadExternalTtsConfig();
  const next: ExternalTtsConfig = {
    provider: input.provider,
    lanBaseUrl: input.lanBaseUrl.trim().replace(/\/+$/, ''),
    lanVoiceUs: input.lanVoiceUs?.trim() || prev.lanVoiceUs,
    lanVoiceUk: input.lanVoiceUk?.trim() || prev.lanVoiceUk,
    azureRegion: input.azureRegion.trim().toLowerCase(),
    azureVoiceUs: input.azureVoiceUs?.trim() || prev.azureVoiceUs,
    azureVoiceUk: input.azureVoiceUk?.trim() || prev.azureVoiceUk,
    hasApiKey: prev.hasApiKey,
  };

  if (input.apiKey !== undefined && input.apiKey.trim().length > 0) {
    const trimmedKey = input.apiKey.trim();
    await SecureStore.setItemAsync(KEY_TTS_API_KEY, trimmedKey);
    cachedApiKey = trimmedKey;
    next.hasApiKey = true;
  }

  await SecureStore.setItemAsync(
    KEY_TTS_CONFIG,
    JSON.stringify({
      provider: next.provider,
      lanBaseUrl: next.lanBaseUrl,
      lanVoiceUs: next.lanVoiceUs,
      lanVoiceUk: next.lanVoiceUk,
      azureRegion: next.azureRegion,
      azureVoiceUs: next.azureVoiceUs,
      azureVoiceUk: next.azureVoiceUk,
    }),
  );

  cachedConfig = next;
  return next;
}

export async function clearExternalTtsApiKey(): Promise<ExternalTtsConfig> {
  await SecureStore.deleteItemAsync(KEY_TTS_API_KEY).catch(() => undefined);
  cachedApiKey = '';
  const prev = await loadExternalTtsConfig();
  cachedConfig = { ...prev, hasApiKey: false };
  return cachedConfig;
}
