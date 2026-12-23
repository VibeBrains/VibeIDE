/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { buildGeminiAudioMessage, buildGeminiAudioStreamEnd, buildGeminiBatchRequest, buildGeminiTranscribeSetup, GEMINI_TRANSCRIBE_BATCH_LIMIT_MS, GEMINI_TRANSCRIBE_BATCH_MODEL, GEMINI_TRANSCRIBE_DIARIZATION_LIMIT_MS, GEMINI_TRANSCRIBE_DIARIZATION_MAX_SPEAKERS, GEMINI_TRANSCRIBE_MODEL, GEMINI_TRANSCRIBE_RENEW_MS, GEMINI_TRANSCRIBE_STREAM_LIMIT_MS, geminiLiveUrl, parseGeminiBatchResponse, parseGeminiLiveMessage } from '../../common/voice/vibeVoiceGeminiLive.js';
import { resolveVoiceCloudMode, resolveVoiceCloudVocabulary, VOICE_VOCABULARY_MAX_TERMS } from '../../common/voice/vibeVoiceConfiguration.js';
import { resolveVoiceEngine } from '../../common/voice/vibeVoiceConfiguration.js';

/**
 * Облачная диктовка: сообщения Gemini Live Transcribe и выбор движка.
 */
suite('vibeVoiceGeminiLive — облачная диктовка', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('сообщения клиента: настройка сессии по профилю, звук, конец потока, адрес', () => {
		assert.deepStrictEqual([
			buildGeminiTranscribeSetup('ru'),
			buildGeminiAudioMessage('AAA='),
			buildGeminiAudioStreamEnd(),
			geminiLiveUrl('k+y'),
		], [
			{ setup: { model: 'models/gemini-transcribe-live-1', generationConfig: { responseModalities: ['TEXT'] }, inputAudioTranscription: { languageCodes: ['ru-RU'], mode: 'SMART' } } },
			{ realtimeInput: { audio: { data: 'AAA=', mimeType: 'audio/pcm;rate=16000' } } },
			{ realtimeInput: { audioStreamEnd: true } },
			'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=k%2By',
		]);
	});

	/**
	 * Режим и словарь — то, чем облачный текст отличается от локального: пунктуация и термины проекта.
	 */
	test('режим и словарь: дословный шлётся явно, пустой словарь поля не создаёт', () => {
		assert.deepStrictEqual([
			buildGeminiTranscribeSetup('en', { mode: 'verbatim' }),
			buildGeminiTranscribeSetup('en', { vocabulary: [] }),
			buildGeminiTranscribeSetup('en', { vocabulary: ['VibeIDE', 'jsonc'] }),
		], [
			{ setup: { model: 'models/gemini-transcribe-live-1', generationConfig: { responseModalities: ['TEXT'] }, inputAudioTranscription: { languageCodes: ['en-US'], mode: 'VERBATIM' } } },
			{ setup: { model: 'models/gemini-transcribe-live-1', generationConfig: { responseModalities: ['TEXT'] }, inputAudioTranscription: { languageCodes: ['en-US'], mode: 'SMART' } } },
			{ setup: { model: 'models/gemini-transcribe-live-1', generationConfig: { responseModalities: ['TEXT'] }, inputAudioTranscription: { languageCodes: ['en-US'], mode: 'SMART', customVocabulary: ['VibeIDE', 'jsonc'] } } },
		]);
	});

	test('настройки облака: умолчание — причёсанный текст, словарь чистится и обрезается', () => {
		const many = Array.from({ length: VOICE_VOCABULARY_MAX_TERMS + 5 }, (_, i) => `term${i}`);
		assert.deepStrictEqual([
			resolveVoiceCloudMode(undefined),
			resolveVoiceCloudMode('verbatim'),
			resolveVoiceCloudMode('что-то своё'),
			resolveVoiceCloudVocabulary(['  VibeIDE  ', 'vibeide', '', 7, 'jsonc']),
			resolveVoiceCloudVocabulary('VibeIDE, jsonc'),
			resolveVoiceCloudVocabulary(many).length,
		], ['smart', 'verbatim', 'smart', ['VibeIDE', 'jsonc'], [], VOICE_VOCABULARY_MAX_TERMS]);
	});

	/** Замена соединения открывается по таймеру за минуту до десятиминутного предела потока. */
	test('замена соединения назначается раньше предела потока', () => {
		assert.deepStrictEqual(
			[GEMINI_TRANSCRIBE_STREAM_LIMIT_MS, GEMINI_TRANSCRIBE_RENEW_MS < GEMINI_TRANSCRIBE_STREAM_LIMIT_MS, GEMINI_TRANSCRIBE_STREAM_LIMIT_MS - GEMINI_TRANSCRIBE_RENEW_MS],
			[600000, true, 60000],
		);
	});

	test('модели Transcribe 1: живой поток и батч до 8 часов, таймкоды и диаризация', () => {
		assert.deepStrictEqual([
			GEMINI_TRANSCRIBE_MODEL,
			GEMINI_TRANSCRIBE_BATCH_MODEL,
			GEMINI_TRANSCRIBE_BATCH_LIMIT_MS,
			GEMINI_TRANSCRIBE_DIARIZATION_LIMIT_MS,
			GEMINI_TRANSCRIBE_DIARIZATION_MAX_SPEAKERS,
		], [
			'gemini-transcribe-live-1',
			'gemini-transcribe-1',
			8 * 60 * 60_000,
			15 * 60_000,
			8,
		]);
	});

	test('батч: запрос по профилю, словарю, таймкодам и диаризации; SMART уступает VERBATIM', () => {
		assert.deepStrictEqual([
			buildGeminiBatchRequest('AAA=', 'audio/wav'),
			buildGeminiBatchRequest('AAA=', 'audio/wav', { profileId: 'ru', timestamps: true, vocabulary: ['VibeIDE'] }),
			buildGeminiBatchRequest('AAA=', 'audio/wav', { profileId: 'en', mode: 'smart', diarization: true }),
			buildGeminiBatchRequest('AAA=', 'audio/wav', { profileId: 'en', mode: 'smart' }),
		], [
			{
				contents: [{ parts: [{ inlineData: { mimeType: 'audio/wav', data: 'AAA=' } }] }],
				generationConfig: { audioTranscriptionConfig: { mode: 'SMART' } },
			},
			{
				contents: [{ parts: [{ inlineData: { mimeType: 'audio/wav', data: 'AAA=' } }] }],
				generationConfig: { audioTranscriptionConfig: { mode: 'VERBATIM', languageCodes: ['ru-RU'], customVocabulary: ['VibeIDE'], wordTimestamp: true } },
			},
			{
				contents: [{ parts: [{ inlineData: { mimeType: 'audio/wav', data: 'AAA=' } }] }],
				generationConfig: { audioTranscriptionConfig: { mode: 'VERBATIM', languageCodes: ['en-US'], diarization: true } },
			},
			{
				contents: [{ parts: [{ inlineData: { mimeType: 'audio/wav', data: 'AAA=' } }] }],
				generationConfig: { audioTranscriptionConfig: { mode: 'SMART', languageCodes: ['en-US'] } },
			},
		]);
	});

	test('батч-ответ: спикер, язык, слова с таймкодами; мусор сообщает ошибку', () => {
		const response = JSON.stringify({
			candidates: [{
				content: {
					parts: [
						{
							text: 'Привет',
							audioTranscription: {
								text: 'Привет',
								languageCode: 'ru',
								speakerLabel: 'spk_1',
								words: [{ word: 'Привет', startOffset: '0s', endOffset: '0.500s' }],
							},
						},
						{ audioTranscription: { text: 'мир', speakerLabel: 'spk_2' } },
					],
				},
			}],
		});
		assert.deepStrictEqual([
			parseGeminiBatchResponse(response),
			parseGeminiBatchResponse('не json'),
			parseGeminiBatchResponse('[]'),
		], [
			{
				segments: [
					{ text: 'Привет', speaker: 'spk_1', language: 'ru', words: [{ word: 'Привет', startOffset: '0s', endOffset: '0.500s' }] },
					{ text: 'мир', speaker: 'spk_2', words: [] },
				],
			},
			{ error: 'unreadable message' },
			{ error: 'unexpected message' },
		]);
	});

	test('сообщения сервера: готовность, промежуточный и финальный текст, goAway, ошибка, мусор', () => {
		assert.deepStrictEqual([
			parseGeminiLiveMessage('{"setupComplete":{}}'),
			parseGeminiLiveMessage('{"serverContent":{"interimInputTranscription":{"text":"при"}}}'),
			parseGeminiLiveMessage('{"serverContent":{"inputTranscription":{"text":"привет"}}}'),
			parseGeminiLiveMessage('{"goAway":{"timeLeft":"10s"}}'),
			parseGeminiLiveMessage('{"error":{"message":"API key not valid"}}'),
			parseGeminiLiveMessage('не json'),
			parseGeminiLiveMessage('{"serverContent":{"inputTranscription":{"text":""}}}'),
		], [
			{ setupComplete: true },
			{ interim: 'при' },
			{ final: 'привет' },
			{ goAway: true },
			{ error: 'API key not valid' },
			{ error: 'unreadable message' },
			{},
		]);
	});

	test('движок: по умолчанию локальный, облачный только явным значением', () => {
		assert.deepStrictEqual([resolveVoiceEngine(undefined), resolveVoiceEngine('gemini'), resolveVoiceEngine('cloud'), resolveVoiceEngine('local')], ['local', 'gemini', 'local', 'local']);
	});
});
