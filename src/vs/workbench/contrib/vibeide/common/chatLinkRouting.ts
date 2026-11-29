/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../base/common/uri.js';

/**
 * Классификация ссылок из рендера чата. Слой чистый (без DOM, без shell,
 * без window.open) — только решение «куда вести клик» и готовый URI.
 *
 * Контракт:
 * - внутренний файл: абсолютный POSIX путь, `file://…`, `vscode-file://vscode-app/…`;
 * - внешний адрес: только `http:`, `https:`, `mailto:`;
 * - всё прочее (`javascript:`, `data:`, относительные пути, неизвестные схемы,
 *   пустая строка) — текст: такая ссылка не открывается и не запускается.
 */
export type ChatLinkKind = 'internal-file' | 'external-url' | 'text';

export interface IChatLinkInternalFile {
	readonly kind: 'internal-file';
	readonly path: string;
	readonly uri: URI;
}

export interface IChatLinkExternalUrl {
	readonly kind: 'external-url';
	readonly href: string;
	readonly uri: URI;
}

export interface IChatLinkText {
	readonly kind: 'text';
	readonly raw: string;
}

export type ChatLinkRoute = IChatLinkInternalFile | IChatLinkExternalUrl | IChatLinkText;

/** Схемы, которые разрешено открывать во внешнем браузере. */
const EXTERNAL_SCHEMES: readonly string[] = ['http', 'https', 'mailto'];

const FILE_URL_PREFIX = 'file://';
const VSCODE_FILE_APP_PREFIX = 'vscode-file://vscode-app';

const SCHEME_PATTERN = /^([a-zA-Z][a-zA-Z0-9+.-]*):/;

function schemeOf(value: string): string | undefined {
	const match = SCHEME_PATTERN.exec(value);
	return match ? match[1].toLowerCase() : undefined;
}

function decodePercent(value: string): string {
	try {
		return decodeURIComponent(value);
	} catch {
		// Битая percent-последовательность: путь отдаём как есть, но не теряем его.
		return value;
	}
}

/** Отрезает `?query` и `#fragment` у URL-формы пути. */
function stripQueryAndFragment(value: string): string {
	let end = value.length;
	const query = value.indexOf('?');
	if (query !== -1 && query < end) {
		end = query;
	}
	const fragment = value.indexOf('#');
	if (fragment !== -1 && fragment < end) {
		end = fragment;
	}
	return value.substring(0, end);
}

/** Путь из URL-формы (`…/<encoded path>`) — только абсолютный, с раскодированием. */
function pathFromUrlTail(tail: string): string | undefined {
	if (!tail.startsWith('/')) {
		return undefined;
	}
	const path = stripQueryAndFragment(tail);
	if (path.length <= 1) {
		return undefined;
	}
	return decodePercent(path);
}

function internalFilePath(raw: string): string | undefined {
	const lower = raw.toLowerCase();

	if (lower.startsWith(VSCODE_FILE_APP_PREFIX)) {
		return pathFromUrlTail(raw.substring(VSCODE_FILE_APP_PREFIX.length));
	}

	if (lower.startsWith(FILE_URL_PREFIX)) {
		return pathFromUrlTail(raw.substring(FILE_URL_PREFIX.length));
	}

	// Абсолютный POSIX путь. `//…` — сетевой путь, к рабочей папке не относится.
	if (raw.startsWith('/') && !raw.startsWith('//')) {
		return raw;
	}

	return undefined;
}

function externalUriPreservingRaw(raw: string): URI {
	const uri = URI.parse(raw);
	Object.defineProperty(uri, 'toString', { value: () => raw });
	return uri;
}

/**
 * Решает, что делать с `href` из markdown-ссылки чата.
 * Пробелы вокруг ссылки отбрасываются, пробелы/кириллица внутри пути сохраняются.
 */
export function classifyChatLink(href: string): ChatLinkRoute {
	const raw = typeof href === 'string' ? href.trim() : '';
	if (raw.length === 0) {
		return { kind: 'text', raw };
	}

	const filePath = internalFilePath(raw);
	if (filePath !== undefined) {
		return { kind: 'internal-file', path: filePath, uri: URI.file(filePath) };
	}

	const scheme = schemeOf(raw);
	if (scheme !== undefined && EXTERNAL_SCHEMES.indexOf(scheme) !== -1) {
		return { kind: 'external-url', href: raw, uri: externalUriPreservingRaw(raw) };
	}

	return { kind: 'text', raw };
}

/** Русское сообщение об отсутствующем файле — с полным путём, без сокращений. */
export function describeMissingFileRu(path: string): string {
	return `Файл не найден: ${path}`;
}
