/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { importAMDNodeModule } from '../../../../../amdX.js';
import { vibeLog } from '../vibeLog.js';
import { OcrRecognizeResponse } from './ocrTransport.js';
import { readPageForOcr } from '../pageVision/pageVisionReader.js';

/**
 * OCR Service for extracting text from images
 * Uses Tesseract.js for browser-based OCR
 */

// Minimal DOM surface used by `extractRegion` (canvas cropping). Declared locally and reached via
// globalThis so this common-layer file needs no DOM lib; region extraction runs only in the browser.
interface OcrImageLike { onload: () => void; onerror: () => void; src: string }
interface OcrCanvas2dContext { drawImage(image: OcrImageLike, sx: number, sy: number, sw: number, sh: number, dx: number, dy: number, dw: number, dh: number): void }
interface OcrCanvasLike { width: number; height: number; getContext(id: '2d'): OcrCanvas2dContext | null; toBlob(callback: (blob: Blob | null) => void, type?: string): void }
const ocrDomGlobals = globalThis as unknown as { document: { createElement(tag: 'canvas'): OcrCanvasLike }; Image: new () => OcrImageLike };

export interface OCRBlock {
	bbox: { x: number; y: number; width: number; height: number };
	text: string;
	type: 'text' | 'code' | 'table' | 'heading' | 'list';
	confidence: number;
}

export interface OCRResult {
	blocks: OCRBlock[];
	tables: Array<{ bbox: OCRBlock['bbox']; rows: string[][] }>;
	code_blocks: OCRBlock[];
	errors: string[]; // any parsing/recognition errors
	fullText: string;
	totalChars: number;
	/** Страницу прочитала модель (`builtin`/`external`): `fullText` — уже готовый Markdown. */
	viaModel?: boolean;
}

function toArrayBuffer(data: Uint8Array): ArrayBuffer {
	const buffer = new ArrayBuffer(data.byteLength);
	new Uint8Array(buffer).set(data);
	return buffer;
}

/** Minimal subset of a Tesseract.js word used during block grouping. */
interface TesseractWord {
	text: string;
	confidence: number;
	bbox: { x0: number; y0: number; x1: number; y1: number };
}

/** Minimal subset of the Tesseract.js `recognize` result we consume. */
interface TesseractRecognizeResult {
	data: { text?: string; words?: TesseractWord[] };
}

/** Minimal subset of the Tesseract.js worker API used by this service. */
interface TesseractWorker {
	recognize(image: Uint8Array): Promise<TesseractRecognizeResult>;
	terminate(): Promise<unknown>;
}

/** Minimal subset of the Tesseract.js module entry used by this service. */
interface TesseractModule {
	createWorker(lang: string): Promise<TesseractWorker>;
}

/**
 * Распознаватель, поставленный снаружи (окно ставит тот, что работает в главном процессе).
 *
 * WHY через установку, а не через внедрение зависимости: эта служба живёт в `common` и вызывается
 * из React-хуков, у которых нет доступа к сервисам воркбенча. Ставит его одна точка — вклад
 * `electron-browser/vibeOcrRemote.contribution.ts`.
 */
export type OcrRemoteRecognizer = (image: Uint8Array) => Promise<OcrRecognizeResponse>;

let remoteRecognizer: OcrRemoteRecognizer | undefined;

export function setOcrRemoteRecognizer(recognizer: OcrRemoteRecognizer | undefined): void {
	remoteRecognizer = recognizer;
}

/** Пустой результат с названной причиной: «не нашли текст» и «не смогли посмотреть» — разное. */
function emptyOcrResult(error: string): OCRResult {
	return { blocks: [], tables: [], code_blocks: [], errors: [error], fullText: '', totalChars: 0 };
}

/**
 * Слова в блоки: слова одной строки склеиваются, рамки объединяются.
 *
 * Вынесено из `extract`, потому что теперь источников слов два — распознаватель в окне и он же в
 * главном процессе, — а разбор у них обязан быть один: иначе два пути однажды дадут разный ответ
 * на одну картинку.
 */
export function buildOcrResult(fullText: string, words: readonly TesseractWord[]): OCRResult {
	const blocks: OCRBlock[] = [];
	const code_blocks: OCRBlock[] = [];
	let currentBlock: OCRBlock | null = null;

	for (const word of words) {
		const bbox = {
			x: word.bbox.x0,
			y: word.bbox.y0,
			width: word.bbox.x1 - word.bbox.x0,
			height: word.bbox.y1 - word.bbox.y0,
		};
		const isCode = /^[{}[\]()=><;:+\-*\/\\|&!@#$%^_]+$/.test(word.text) ||
			/^(function|const|let|var|if|for|while|return|import|export)/i.test(word.text);
		const block: OCRBlock = { bbox, text: word.text, type: isCode ? 'code' : 'text', confidence: word.confidence || 0 };
		if (isCode) { code_blocks.push(block); }

		if (!currentBlock || Math.abs(bbox.y - currentBlock.bbox.y) > bbox.height * 0.5) {
			if (currentBlock) { blocks.push(currentBlock); }
			currentBlock = { ...block };
		} else {
			currentBlock.text += ' ' + block.text;
			currentBlock.bbox = {
				x: Math.min(currentBlock.bbox.x, bbox.x),
				y: Math.min(currentBlock.bbox.y, bbox.y),
				width: Math.max(currentBlock.bbox.x + currentBlock.bbox.width, bbox.x + bbox.width) - Math.min(currentBlock.bbox.x, bbox.x),
				height: Math.max(currentBlock.bbox.y + currentBlock.bbox.height, bbox.y + bbox.height) - Math.min(currentBlock.bbox.y, bbox.y),
			};
		}
	}
	if (currentBlock) { blocks.push(currentBlock); }

	return { blocks, tables: [], code_blocks, errors: [], fullText, totalChars: fullText.length };
}

/**
 * OCR Service interface
 */
export interface IOCRService {
	/**
	 * Extract text from image
	 * @param imageData Image as Uint8Array
	 * @param mimeType Image MIME type
	 * @returns Structured OCR result
	 */
	extract(imageData: Uint8Array, mimeType: string): Promise<OCRResult>;

	/**
	 * Extract text from a tiled region of image
	 * @param imageData Full image data
	 * @param mimeType Image MIME type
	 * @param bbox Bounding box {x, y, width, height} to extract from
	 * @returns OCR result for that region
	 */
	extractRegion(imageData: Uint8Array, mimeType: string, bbox: { x: number; y: number; width: number; height: number }): Promise<OCRResult>;
}

/**
 * Browser-based OCR using Tesseract.js
 * Dynamically loaded to avoid bundle size bloat
 */
export class TesseractOCRService implements IOCRService {
	private tesseractWorker: TesseractWorker | null = null;
	private workerInitialized = false;

	private async ensureWorker(): Promise<TesseractWorker> {
		if (this.workerInitialized && this.tesseractWorker) { return this.tesseractWorker; }

		try {
			// Dynamic import to avoid bundle bloat — kept guarded in case the package fails to load at runtime.
			// The previous .catch swallowed the real reason silently; surface it once so failures can be diagnosed.
			let importError: unknown = null;
			const tesseractModule = await importAMDNodeModule<TesseractModule>('tesseract.js', 'dist/tesseract.min.js').catch((err) => { importError = err; return null; });
			if (!tesseractModule) {
				const reason = importError instanceof Error ? importError.message : String(importError);
				vibeLog.warn('ocr', '[OCR] tesseract.js dynamic import failed:', reason);
				throw new Error(`tesseract.js failed to load: ${reason}`);
			}
			const { createWorker } = tesseractModule;
			const worker = await createWorker('eng');
			this.tesseractWorker = worker;
			this.workerInitialized = true;
			return worker;
		} catch (error: unknown) {
			vibeLog.error('ocr', 'Failed to initialize Tesseract worker:', error);
			const message = error instanceof Error ? error.message : '';
			throw new Error(`OCR service unavailable: ${message || 'Tesseract.js failed to load'}`);
		}
	}

	async extract(imageData: Uint8Array, mimeType: string): Promise<OCRResult> {
		// Чтение страницы моделью, если человек выбрал её в настройках («Чтение сканов»).
		//
		// Решение «модель или Tesseract» и откат при ошибке — в чистом `common/pageVision/pageReader.ts`;
		// сюда приходит только готовый Markdown. `undefined` — движок прежний (Tesseract) либо модель
		// не ответила, и тогда страница читается как раньше, без единой разницы в этом пути.
		const viaModel = await readPageForOcr(imageData);
		if (viaModel !== undefined) {
			return {
				blocks: [],
				tables: [],
				code_blocks: [],
				errors: [],
				fullText: viaModel,
				totalChars: viaModel.length,
				viaModel: true,
			};
		}

		// Распознаватель из главного процесса, если его туда поставили при старте окна.
		//
		// В окне `new Worker(<строка>)` запрещён Trusted Types, поэтому здешний путь там не
		// поднимается вовсе. Держим оба: в вебе и в тестах окна нет главного процесса, и падать
		// из-за его отсутствия нечестно.
		const viaMain = remoteRecognizer;
		if (viaMain) {
			const recognized = await viaMain(imageData);
			if (!recognized.ok) {
				return emptyOcrResult(recognized.error);
			}
			return buildOcrResult(recognized.text, recognized.words);
		}

		const tesseractWorker = await this.ensureWorker();

		try {
			const result = await tesseractWorker.recognize(imageData);

			// Parse Tesseract result into structured format
			const blocks: OCRBlock[] = [];
			const code_blocks: OCRBlock[] = [];
			const errors: string[] = [];

			// Process words into blocks (simple grouping by proximity)
			if (result.data.words) {
				let currentBlock: OCRBlock | null = null;

				for (const word of result.data.words) {
					const bbox = {
						x: word.bbox.x0,
						y: word.bbox.y0,
						width: word.bbox.x1 - word.bbox.x0,
						height: word.bbox.y1 - word.bbox.y0,
					};

					// Detect code-like text (simple heuristics)
					const isCode = /^[{}[\]()=><;:+\-*\/\\|&!@#$%^_]+$/.test(word.text) ||
						/^(function|const|let|var|if|for|while|return|import|export)/i.test(word.text);

					const block: OCRBlock = {
						bbox,
						text: word.text,
						type: isCode ? 'code' : 'text',
						confidence: word.confidence || 0,
					};

					if (isCode) {
						code_blocks.push(block);
					}

					// Simple grouping: merge words on same line
					if (!currentBlock || Math.abs(bbox.y - currentBlock.bbox.y) > bbox.height * 0.5) {
						if (currentBlock) { blocks.push(currentBlock); }
						currentBlock = { ...block };
					} else {
						currentBlock.text += ' ' + block.text;
						// Merge bounding boxes
						currentBlock.bbox = {
							x: Math.min(currentBlock.bbox.x, bbox.x),
							y: Math.min(currentBlock.bbox.y, bbox.y),
							width: Math.max(currentBlock.bbox.x + currentBlock.bbox.width, bbox.x + bbox.width) - Math.min(currentBlock.bbox.x, bbox.x),
							height: Math.max(currentBlock.bbox.y + currentBlock.bbox.height, bbox.y + bbox.height) - Math.min(currentBlock.bbox.y, bbox.y),
						};
					}
				}

				if (currentBlock) { blocks.push(currentBlock); }
			}

			// Extract full text
			const fullText = result.data.text || '';

			return {
				blocks,
				tables: [], // Table detection would require additional processing
				code_blocks,
				errors,
				fullText,
				totalChars: fullText.length,
			};
		} catch (error: unknown) {
			const message = error instanceof Error ? error.message : '';
			return {
				blocks: [],
				tables: [],
				code_blocks: [],
				errors: [message || 'OCR failed'],
				fullText: '',
				totalChars: 0,
			};
		}
	}

	async extractRegion(
		imageData: Uint8Array,
		mimeType: string,
		bbox: { x: number; y: number; width: number; height: number }
	): Promise<OCRResult> {
		// Crop the image to the region before OCR for better accuracy
		const blob = new Blob([toArrayBuffer(imageData)], { type: mimeType });
		const img = new ocrDomGlobals.Image();
		const url = URL.createObjectURL(blob);

		return new Promise((resolve, reject) => {
			img.onload = async () => {
				URL.revokeObjectURL(url);

				try {
					// Create canvas and crop to region
					const canvas = ocrDomGlobals.document.createElement('canvas');
					canvas.width = bbox.width;
					canvas.height = bbox.height;
					const ctx = canvas.getContext('2d');
					if (!ctx) {
						reject(new Error('Failed to get canvas context'));
						return;
					}

					// Draw the cropped region
					ctx.drawImage(
						img,
						bbox.x, bbox.y, bbox.width, bbox.height,
						0, 0, bbox.width, bbox.height
					);

					// Convert canvas to blob then to Uint8Array
					const croppedBlob = await new Promise<Blob>((res, rej) => {
						canvas.toBlob((blob) => {
							if (blob) { res(blob); }
							else { rej(new Error('Failed to create blob')); }
						}, mimeType);
					});

					const croppedArrayBuffer = await croppedBlob.arrayBuffer();
					const croppedData = new Uint8Array(croppedArrayBuffer);

					// Run OCR on cropped image
					const result = await this.extract(croppedData, mimeType);

					// Adjust bounding boxes to be relative to original image coordinates
					const adjusted = {
						...result,
						blocks: result.blocks.map(b => ({
							...b,
							bbox: {
								x: b.bbox.x + bbox.x,
								y: b.bbox.y + bbox.y,
								width: b.bbox.width,
								height: b.bbox.height,
							}
						})),
						code_blocks: result.code_blocks.map(b => ({
							...b,
							bbox: {
								x: b.bbox.x + bbox.x,
								y: b.bbox.y + bbox.y,
								width: b.bbox.width,
								height: b.bbox.height,
							}
						})),
					};

					resolve(adjusted);
				} catch (error) {
					reject(error);
				}
			};

			img.onerror = () => {
				URL.revokeObjectURL(url);
				reject(new Error('Failed to load image for region extraction'));
			};

			img.src = url;
		});
	}

	async terminate(): Promise<void> {
		if (this.tesseractWorker) {
			await this.tesseractWorker.terminate();
			this.tesseractWorker = null;
			this.workerInitialized = false;
		}
	}
}

// Singleton instance
let ocrServiceInstance: IOCRService | null = null;

/**
 * Get the OCR service instance
 * Lazy-loads Tesseract.js
 */
export function getOCRService(): IOCRService {
	if (!ocrServiceInstance) {
		ocrServiceInstance = new TesseractOCRService();
	}
	return ocrServiceInstance;
}

