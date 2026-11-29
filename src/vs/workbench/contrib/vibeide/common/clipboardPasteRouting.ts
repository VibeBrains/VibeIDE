/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Единый контракт вставки в чат: по метаданным буфера решает, что делать.
 * Слой чистый — ни DOM, ни чтения содержимого, ни побочных эффектов.
 *
 * Приоритет: файлы > `text/uri-list` > текст > ничего. Файлы важнее текста,
 * даже когда рядом в буфере лежат `image/png` и `text/uri-list`.
 */
export type ClipboardPasteAction = 'attach-files' | 'attach-uri' | 'paste-text' | 'ignore';

export interface IClipboardPasteInput {
	readonly types: readonly string[];
	readonly fileCount: number;
}

export interface IClipboardPasteDecision {
	readonly action: ClipboardPasteAction;
	readonly preventDefault: boolean;
}

export interface IClipboardPasteItemLike {
	readonly kind?: string;
	readonly type?: string;
}

export interface IClipboardPasteDebugInput {
	readonly types: readonly string[];
	readonly items: readonly IClipboardPasteItemLike[];
	readonly fileCount: number;
}

export interface IClipboardPasteDebugItem {
	kind?: string;
	type?: string;
}

/** Диагностика печатает только метаданные: без содержимого и без путей. */
export interface IClipboardPasteDebugInfo {
	types: string[];
	items: IClipboardPasteDebugItem[];
	fileCount: number;
}

const URI_LIST_TYPE = 'text/uri-list';
const PLAIN_TEXT_TYPES: readonly string[] = ['text/plain', 'text/html'];

function normalizeTypes(types: readonly string[] | undefined): string[] {
	if (!Array.isArray(types)) {
		return [];
	}
	const result: string[] = [];
	for (const type of types) {
		if (typeof type === 'string') {
			result.push(type.trim().toLowerCase());
		}
	}
	return result;
}

export function classifyClipboardPaste(input: IClipboardPasteInput): IClipboardPasteDecision {
	const types = normalizeTypes(input?.types);
	const fileCount = typeof input?.fileCount === 'number' ? input.fileCount : 0;

	if (fileCount > 0) {
		return { action: 'attach-files', preventDefault: true };
	}

	if (types.indexOf(URI_LIST_TYPE) !== -1) {
		return { action: 'attach-uri', preventDefault: true };
	}

	for (const type of types) {
		if (PLAIN_TEXT_TYPES.indexOf(type) !== -1) {
			return { action: 'paste-text', preventDefault: false };
		}
	}

	return { action: 'ignore', preventDefault: false };
}

/**
 * Метаданные буфера для лога: только `types`, вид и тип элементов, число файлов.
 * Содержимое (`content`, `getAsFile()`, тексты, пути) сюда не попадает никогда.
 */
export function clipboardPasteDebug(input: IClipboardPasteDebugInput): IClipboardPasteDebugInfo {
	const types: string[] = [];
	if (Array.isArray(input?.types)) {
		for (const type of input.types) {
			if (typeof type === 'string') {
				types.push(type);
			}
		}
	}

	const items: IClipboardPasteDebugItem[] = [];
	if (Array.isArray(input?.items)) {
		for (const item of input.items) {
			const debugItem: IClipboardPasteDebugItem = {};
			if (typeof item?.kind === 'string') {
				debugItem.kind = item.kind;
			}
			if (typeof item?.type === 'string') {
				debugItem.type = item.type;
			}
			items.push(debugItem);
		}
	}

	return {
		types,
		items,
		fileCount: typeof input?.fileCount === 'number' ? input.fileCount : 0,
	};
}
