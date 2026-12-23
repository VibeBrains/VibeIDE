/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { VoiceProfileId, VOICE_SAMPLE_RATE } from './vibeVoiceTypes.js';
import { VoiceCloudMode } from './vibeVoiceConfiguration.js';

/**
 * Cloud transcription through Gemini Transcribe — the wire messages, as pure functions.
 *
 * WHY these models and not `gemini-3.8-live`: the Live conversational model answers only with audio, so
 * using it as speech-to-text pays for speech nobody listens to. `gemini-transcribe-live-1` is the
 * streaming transcription pipeline (text out, interim and final transcripts, `ru-RU` among its 88
 * languages); `gemini-transcribe-1` transcribes finished recordings up to 8 hours, with word-level
 * timestamps and speaker diarization up to 8 speakers on recordings up to 15 minutes. Both take up
 * to 1,000 custom terms (docs.cloud.google.com/gemini/platform/models/gemini/transcribe-1, checked
 * 23.12.2026; ai.google.dev/gemini-api/docs/pricing, checked 23.12.2026).
 */

/**
 * Hard limit of one transcription stream, from the vendor's page: «Up to 10 minutes per connection
 * (continuous with session resumption)» (docs.cloud.google.com/gemini/platform/models/gemini/transcribe-1,
 * checked 23.12.2026).
 */
export const GEMINI_TRANSCRIBE_STREAM_LIMIT_MS = 10 * 60_000;

/**
 * When a session opens its replacement, before the limit rather than after it.
 *
 * The vendor documents session resumption, but this session does not resume a handle; waiting for
 * `goAway` is waiting for a signal that may never come — and then the socket just closes mid-dictation.
 * The margin is a minute: enough for the new connection to finish its setup while the old one still
 * carries audio.
 */
export const GEMINI_TRANSCRIBE_RENEW_MS = GEMINI_TRANSCRIBE_STREAM_LIMIT_MS - 60_000;

/** The Live model that transcribes and does not talk back. */
export const GEMINI_TRANSCRIBE_MODEL = 'gemini-transcribe-live-1';

/** The batch model for pre-recorded audio; it replaced the old Gemini 3.5 Transcribe name. */
export const GEMINI_TRANSCRIBE_BATCH_MODEL = 'gemini-transcribe-1';

/**
 * Limit of a pre-recorded file: up to 8 hours for transcription and word-level timestamps
 * (docs.cloud.google.com/gemini/platform/models/gemini/transcribe-1, checked 23.12.2026).
 */
export const GEMINI_TRANSCRIBE_BATCH_LIMIT_MS = 8 * 60 * 60_000;

/** Speaker diarization is supported only for recordings up to 15 minutes (same vendor page, checked 23.12.2026). */
export const GEMINI_TRANSCRIBE_DIARIZATION_LIMIT_MS = 15 * 60_000;

/** Up to 8 individual speakers are labelled when diarization is on (same vendor page, checked 23.12.2026). */
export const GEMINI_TRANSCRIBE_DIARIZATION_MAX_SPEAKERS = 8;

const GEMINI_LIVE_ENDPOINT = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';

/** BCP-47 code Live Transcribe expects for each dictation profile. */
const LANGUAGE_OF_PROFILE: Readonly<Record<VoiceProfileId, string>> = { ru: 'ru-RU', en: 'en-US' };

/** WebSocket URL with the key as the query parameter the API documents. */
export function geminiLiveUrl(apiKey: string): string {
	return `${GEMINI_LIVE_ENDPOINT}?key=${encodeURIComponent(apiKey)}`;
}

/** What the caller wants from the transcript, beyond the language. */
export interface GeminiTranscribeOptions {
	/** `SMART` tidies the text; `VERBATIM` is the vendor's default and is sent explicitly. */
	readonly mode?: VoiceCloudMode;
	/** Project terms to bias recognition towards. Empty list — the field is not sent at all. */
	readonly vocabulary?: readonly string[];
}

/** First message of a connection: model, text-only responses, transcription in the profile's language. */
export function buildGeminiTranscribeSetup(profileId: VoiceProfileId, options: GeminiTranscribeOptions = {}): object {
	const vocabulary = options.vocabulary ?? [];
	return {
		setup: {
			model: `models/${GEMINI_TRANSCRIBE_MODEL}`,
			generationConfig: { responseModalities: ['TEXT'] },
			inputAudioTranscription: {
				languageCodes: [LANGUAGE_OF_PROFILE[profileId]],
				mode: options.mode === 'verbatim' ? 'VERBATIM' : 'SMART',
				// An empty list is not «no preference» to every API — it is a list. Omit the field instead.
				...(vocabulary.length > 0 ? { customVocabulary: [...vocabulary] } : {}),
			},
		},
	};
}

/** What a finished recording asks of `gemini-transcribe-1`, beyond the audio itself. */
export interface GeminiBatchTranscribeOptions {
	/** Profile whose language is sent as a hint; absent — automatic language detection. */
	readonly profileId?: VoiceProfileId;
	/** `SMART` tidies the text; `VERBATIM` keeps every word and is required for timestamps and diarization. */
	readonly mode?: VoiceCloudMode;
	/** Project terms to bias recognition towards. Empty list — the field is not sent at all. */
	readonly vocabulary?: readonly string[];
	/** Force-aligned word timing: `words` with `word`, `startOffset`, `endOffset` in the response. */
	readonly timestamps?: boolean;
	/** Label up to 8 speakers; only for recordings up to 15 minutes. */
	readonly diarization?: boolean;
}

/**
 * GenerateContent request body for a finished recording on `gemini-transcribe-1`.
 *
 * Field names follow the Gemini API discovery schema (`generationConfig.audioTranscriptionConfig`,
 * `wordTimestamp`, `diarization`, `languageCodes`, `customVocabulary`, `mode`; checked 23.12.2026).
 * SMART is incompatible with word timestamps and diarization, so asking for either selects VERBATIM.
 */
export function buildGeminiBatchRequest(audioBase64: string, mimeType: string, options: GeminiBatchTranscribeOptions = {}): object {
	const vocabulary = options.vocabulary ?? [];
	const timestamps = options.timestamps === true;
	const diarization = options.diarization === true;
	const verbatim = options.mode === 'verbatim' || timestamps || diarization;
	return {
		contents: [{ parts: [{ inlineData: { mimeType, data: audioBase64 } }] }],
		generationConfig: {
			audioTranscriptionConfig: {
				mode: verbatim ? 'VERBATIM' : 'SMART',
				...(options.profileId ? { languageCodes: [LANGUAGE_OF_PROFILE[options.profileId]] } : {}),
				...(vocabulary.length > 0 ? { customVocabulary: [...vocabulary] } : {}),
				...(timestamps ? { wordTimestamp: true } : {}),
				...(diarization ? { diarization: true } : {}),
			},
		},
	};
}

/** One timed word from a batch response; offsets are Google duration strings relative to the audio start. */
export interface GeminiBatchWord {
	readonly word: string;
	readonly startOffset?: string;
	readonly endOffset?: string;
}

/** One speaker/language segment of a batch transcript. */
export interface GeminiBatchSegment {
	readonly text: string;
	readonly speaker?: string;
	readonly language?: string;
	readonly words: readonly GeminiBatchWord[];
}

export type GeminiBatchParseResult =
	| { readonly segments: readonly GeminiBatchSegment[] }
	| { readonly error: string };

/**
 * Reads a GenerateContent response of `gemini-transcribe-1`: each part's `audioTranscription` carries
 * the text, detected language, speaker label and word timings (discovery schema `Part.audioTranscription`,
 * `AudioTranscription`, `WordInfo`, checked 23.12.2026).
 */
export function parseGeminiBatchResponse(text: string): GeminiBatchParseResult {
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		return { error: 'unreadable message' };
	}
	if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
		return { error: 'unexpected message' };
	}
	const candidates = (parsed as { candidates?: unknown }).candidates;
	const first = Array.isArray(candidates) && candidates[0] && typeof candidates[0] === 'object'
		? candidates[0] as Record<string, unknown>
		: undefined;
	const content = first?.content && typeof first.content === 'object' ? first.content as Record<string, unknown> : undefined;
	const parts = Array.isArray(content?.parts) ? content.parts : [];
	const segments: GeminiBatchSegment[] = [];
	for (const part of parts) {
		if (!part || typeof part !== 'object') {
			continue;
		}
		const p = part as Record<string, unknown>;
		const transcription = p.audioTranscription && typeof p.audioTranscription === 'object' ? p.audioTranscription as Record<string, unknown> : undefined;
		const textValue = typeof transcription?.text === 'string' && transcription.text.length > 0
			? transcription.text
			: typeof p.text === 'string' && p.text.length > 0 ? p.text : undefined;
		if (!textValue && !transcription) {
			continue;
		}
		const speaker = typeof transcription?.speakerLabel === 'string' && transcription.speakerLabel.length > 0 ? transcription.speakerLabel : undefined;
		const language = typeof transcription?.languageCode === 'string' && transcription.languageCode.length > 0 ? transcription.languageCode : undefined;
		const rawWords = Array.isArray(transcription?.words) ? transcription.words : [];
		const words: GeminiBatchWord[] = [];
		for (const rawWord of rawWords) {
			if (!rawWord || typeof rawWord !== 'object') {
				continue;
			}
			const w = rawWord as Record<string, unknown>;
			if (typeof w.word !== 'string') {
				continue;
			}
			words.push({
				word: w.word,
				...(typeof w.startOffset === 'string' ? { startOffset: w.startOffset } : {}),
				...(typeof w.endOffset === 'string' ? { endOffset: w.endOffset } : {}),
			});
		}
		segments.push({
			text: textValue ?? '',
			...(speaker ? { speaker } : {}),
			...(language ? { language } : {}),
			words,
		});
	}
	return { segments };
}

/** One chunk of 16 kHz mono PCM16, base64-encoded. */
export function buildGeminiAudioMessage(pcmBase64: string): object {
	return { realtimeInput: { audio: { data: pcmBase64, mimeType: `audio/pcm;rate=${VOICE_SAMPLE_RATE}` } } };
}

/** End of the audio stream: the service commits what it heard. */
export function buildGeminiAudioStreamEnd(): object {
	return { realtimeInput: { audioStreamEnd: true } };
}

/** What one server message means for a dictation session. Fields are independent: one message may carry several. */
export interface GeminiLiveEvent {
	readonly setupComplete?: true;
	readonly interim?: string;
	readonly final?: string;
	/** The server will close the connection soon — reconnect before the audio is cut. */
	readonly goAway?: true;
	readonly error?: string;
}

/** A server message, parsed; anything unreadable is reported as an error rather than ignored. */
export function parseGeminiLiveMessage(text: string): GeminiLiveEvent {
	let message: Record<string, unknown>;
	try {
		const parsed: unknown = JSON.parse(text);
		if (!parsed || typeof parsed !== 'object') {
			return { error: 'unexpected message' };
		}
		message = parsed as Record<string, unknown>;
	} catch {
		return { error: 'unreadable message' };
	}
	const content = message.serverContent && typeof message.serverContent === 'object' ? message.serverContent as Record<string, unknown> : undefined;
	const textOf = (value: unknown): string | undefined => {
		const t = value && typeof value === 'object' ? (value as { text?: unknown }).text : undefined;
		return typeof t === 'string' && t.length > 0 ? t : undefined;
	};
	const error = message.error && typeof message.error === 'object' ? (message.error as { message?: unknown }).message : undefined;
	const interim = textOf(content?.interimInputTranscription);
	const final = textOf(content?.inputTranscription);
	return {
		...(message.setupComplete !== undefined ? { setupComplete: true as const } : {}),
		...(interim ? { interim } : {}),
		...(final ? { final } : {}),
		...(message.goAway !== undefined ? { goAway: true as const } : {}),
		...(typeof error === 'string' ? { error } : {}),
	};
}
