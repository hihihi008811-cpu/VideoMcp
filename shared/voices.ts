// Voice types and rules shared by the website, the Worker and the Claude tools.

export type ProviderId = 'piper' | 'google' | 'fpt' | 'gemini';

export interface Range {
  min: number;
  max: number;
  step: number;
  default: number;
}

/** Files of a model that runs in the browser. */
export interface DeviceModel {
  modelUrl: string;
  configUrl: string;
  speaker: number;
  sizeBytes: number;
}

export interface Voice {
  id: string;
  name: string;
  /** BCP 47, for example vi-VN. */
  language: string;
  accent: 'north' | 'central' | 'south' | null;
  gender: 'female' | 'male' | 'neutral' | 'unknown';
  provider: ProviderId;
  model: string;
  /** 'device' is made on the phone and is free; 'server' is made by a paid provider. */
  engine: 'device' | 'server';
  operation: string;
  creditsPer1000: number;
  speed: Range | null;
  pitch: Range | null;
  /** Lower than the site's limit for some voices. */
  maxCharacters: number | null;
  /** A free recorded sample. Server voices without one use the preview endpoint. */
  sampleUrl: string | null;
  favorite: boolean;
  license: { name: string; url: string; note: string };
  device: DeviceModel | null;
}

export interface VoicePage {
  voices: Voice[];
  next: string | null;
}

export interface VoiceProviderInfo {
  id: ProviderId;
  name: string;
  configured: boolean;
  voices: number;
}

export interface VoiceFacets {
  total: number;
  providers: VoiceProviderInfo[];
  languages: { code: string; voices: number }[];
  genders: string[];
  accents: string[];
  maxCharacters: number;
}

export interface VoiceFilters {
  q?: string;
  language?: string;
  gender?: string;
  accent?: string;
  provider?: string;
  list?: 'all' | 'favorites' | 'recent';
  cursor?: string;
  limit?: number;
}

export interface ClipInfo {
  id: string;
  voiceName: string;
  characters: number;
  credits: number;
  createdAt: number;
  expiresAt: number;
}

export interface Clip extends ClipInfo {
  contentType: string;
  /** Base64. */
  audio: string;
}

export interface AdminVoiceModel {
  id: string;
  provider: ProviderId;
  name: string;
  commercialUse: 'allowed' | 'restricted' | 'forbidden' | 'unreviewed';
  enabled: number;
  voices: number;
  licenseName: string;
  licenseUrl: string;
  licenseNote: string;
}

export interface AdminVoices {
  providers: (VoiceProviderInfo & { syncedAt: number | null })[];
  models: AdminVoiceModel[];
}

/** Longest text for a voice made on the device. */
export const DEVICE_MAX_CHARACTERS = 5000;

/** Text as it is counted and spoken. */
export const cleanText = (text: string): string => text.normalize('NFC').trim();

/** Characters as people count them: an accented letter or emoji is one. */
export const countCharacters = (text: string): number => Array.from(cleanText(text)).length;

/** Lower case without accents, so "giong mien nam" finds "giọng miền Nam". */
export const searchable = (text: string): string =>
  text
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/đ/g, 'd');
