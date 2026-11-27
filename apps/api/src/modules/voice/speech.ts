/**
 * Server-side speech-to-text abstraction. Keys stay on the server; audio is processed in memory and
 * never stored. Candidate production providers with Punjabi (pa-IN) and Hindi (hi-IN) support:
 * Google Cloud Speech-to-Text, Azure AI Speech, and Indic-focused services such as Sarvam AI or a
 * self-hosted AI4Bharat IndicConformer model. None is configured in this build.
 */
import { AppError } from '../../common/errors';

export type SpeechLanguage = 'pa-IN' | 'hi-IN' | 'en-IN';

export interface SpeechProvider {
  readonly name: string;
  transcribe(audio: Buffer, mimeType: string, language: SpeechLanguage): Promise<{ transcript: string }>;
}

export const SPEECH_PROVIDER = Symbol('SPEECH_PROVIDER');

/** Default: refuse honestly instead of pretending to understand audio. */
export class NoSpeechProvider implements SpeechProvider {
  readonly name = 'none';
  async transcribe(): Promise<{ transcript: string }> {
    throw new AppError(
      'INTERNAL',
      503,
      'Server speech recognition is not configured. Use the phone’s voice typing, or type the entry.',
    );
  }
}

/**
 * Development/test only: treats the uploaded bytes as UTF-8 text, so tests and local demos can
 * exercise the full upload → transcript → draft flow without a real speech service.
 */
export class MockSpeechProvider implements SpeechProvider {
  readonly name = 'mock';
  async transcribe(audio: Buffer): Promise<{ transcript: string }> {
    const transcript = audio.toString('utf8').trim();
    if (!transcript) throw new AppError('VALIDATION_FAILED', 400, 'Nothing was heard. Please try again closer to the phone.');
    return { transcript };
  }
}

export function createSpeechProvider(kind: 'none' | 'mock'): SpeechProvider {
  return kind === 'mock' ? new MockSpeechProvider() : new NoSpeechProvider();
}

export const ACCEPTED_AUDIO = ['audio/webm', 'audio/ogg', 'audio/wav', 'audio/x-wav', 'audio/mpeg', 'audio/mp4', 'audio/aac'] as const;
export const MAX_AUDIO_BYTES = 2 * 1024 * 1024;
