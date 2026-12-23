/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Общий seam внешних вложений: drop на композере и change скрытого input скрепки проходят через
// routeAttachmentFiles. Решает содержимое, а не имя файла: сигнатуры архивов и исполняемых файлов
// сильнее расширения, текст узнаётся по строгому UTF-8 или UTF-16LE с BOM. Изображения и PDF идут
// как раньше. Непонятное уходит в unsupported — вызывающий код показывает видимую ошибку, а не
// молча теряет файл. Распаковки архивов здесь нет: архив принимается манифестом (см.
// common/chatFileAttachments.ts).

import { stripAnsiEscapeSequences } from '../common/chatFileAttachments.js';
import { isOfficeZip, officeDocumentKindFromFilename } from '../common/officeDocumentText.js';

/** Сколько байт начала файла читается, чтобы принять решение по содержимому */
export const ATTACHMENT_SNIFF_BYTES = 8 * 1024;

/** Расширение → MIME: только типы, которые чат умеет обрабатывать как изображения/PDF */
const EXTENSION_MIME: Record<string, string> = {
	png: 'image/png',
	jpg: 'image/jpeg',
	jpeg: 'image/jpeg',
	webp: 'image/webp',
	gif: 'image/gif',
	svg: 'image/svg+xml',
	pdf: 'application/pdf',
};

const UNKNOWN_MIME_TYPES = new Set(['', 'application/octet-stream']);

/**
 * Расширения текстовых файлов — подсказка, когда содержимое ничего не сказало (например, файл
 * пустой). Сам текст всё равно подтверждается содержимым: .md с байтами MZ уйдёт в binaries.
 */
const TEXT_EXTENSIONS = new Set([
	'md', 'markdown', 'mdx', 'txt', 'text', 'log', 'ini', 'cfg', 'conf', 'env', 'properties',
	'json', 'jsonc', 'json5', 'yaml', 'yml', 'toml', 'xml', 'csv', 'tsv',
	'html', 'htm', 'xhtml', 'css', 'scss', 'sass', 'less',
	'js', 'mjs', 'cjs', 'jsx', 'ts', 'mts', 'cts', 'tsx', 'vue', 'svelte',
	'py', 'pyi', 'rb', 'go', 'rs', 'java', 'kt', 'kts', 'scala', 'c', 'h', 'cc', 'cpp', 'cxx',
	'hpp', 'cs', 'php', 'pl', 'lua', 'dart', 'swift', 'm', 'mm',
	'sh', 'bash', 'zsh', 'fish', 'ps1', 'psm1', 'bat', 'cmd', 'sql', 'graphql', 'gql', 'proto',
	'gradle', 'gitignore', 'gitattributes', 'editorconfig', 'dockerignore', 'npmrc', 'nvmrc', 'lock',
]);

/** Расширения архивов: тот же бакет, что и по сигнатуре, — манифест без распаковки */
const ARCHIVE_EXTENSIONS = new Set([
	'zip', '7z', 'rar', 'tar', 'gz', 'gzip', 'tgz', 'tbz', 'tbz2', 'txz', 'bz2', 'xz', 'zst', 'zstd', 'jar',
]);

interface Signature {
	readonly format?: string;
	readonly bytes: readonly number[];
	/** Смещение в сэмпле: у tar магия `ustar` живёт на 257-м байте заголовка */
	readonly offset?: number;
}

const ARCHIVE_SIGNATURES: readonly Signature[] = [
	{ format: 'zip', bytes: [0x50, 0x4B, 0x03, 0x04] },
	{ format: 'zip', bytes: [0x50, 0x4B, 0x05, 0x06] },
	{ format: 'zip', bytes: [0x50, 0x4B, 0x07, 0x08] },
	{ format: '7z', bytes: [0x37, 0x7A, 0xBC, 0xAF, 0x27, 0x1C] },
	{ format: 'rar', bytes: [0x52, 0x61, 0x72, 0x21, 0x1A, 0x07] },
	{ format: 'gzip', bytes: [0x1F, 0x8B] },
	{ format: 'bzip2', bytes: [0x42, 0x5A, 0x68] },
	{ format: 'xz', bytes: [0xFD, 0x37, 0x7A, 0x58, 0x5A, 0x00] },
	{ format: 'zstd', bytes: [0x28, 0xB5, 0x2F, 0xFD] },
	{ format: 'tar', bytes: [0x75, 0x73, 0x74, 0x61, 0x72], offset: 257 },
];

const BINARY_SIGNATURES: readonly Signature[] = [
	{ format: 'PE', bytes: [0x4D, 0x5A] }, // MZ: .exe/.dll Windows
	{ format: 'ELF', bytes: [0x7F, 0x45, 0x4C, 0x46] },
	{ format: 'Mach-O', bytes: [0xFE, 0xED, 0xFA, 0xCE] },
	{ format: 'Mach-O', bytes: [0xCE, 0xFA, 0xED, 0xFE] },
	{ format: 'Mach-O', bytes: [0xFE, 0xED, 0xFA, 0xCF] },
	{ format: 'Mach-O', bytes: [0xCF, 0xFA, 0xED, 0xFE] },
	{ format: 'Mach-O или Java class', bytes: [0xCA, 0xFE, 0xBA, 0xBE] },
	{ format: 'WebAssembly', bytes: [0x00, 0x61, 0x73, 0x6D] },
	{ format: 'SQLite', bytes: [0x53, 0x51, 0x4C, 0x69, 0x74, 0x65, 0x20, 0x66, 0x6F, 0x72, 0x6D, 0x61, 0x74, 0x20, 0x33, 0x00] },
];

const IMAGE_SIGNATURES: readonly { readonly mime: string; readonly bytes: readonly number[] }[] = [
	{ mime: 'image/png', bytes: [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A] },
	{ mime: 'image/jpeg', bytes: [0xFF, 0xD8, 0xFF] },
	{ mime: 'image/gif', bytes: [0x47, 0x49, 0x46, 0x38] },
];

const PDF_SIGNATURE = [0x25, 0x50, 0x44, 0x46, 0x2D]; // %PDF-

/** Управляющие байты, которых не бывает в тексте (табуляция/перевод строки разрешены) */
const DISALLOWED_CONTROLS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

export interface RoutedAttachmentFiles {
	images: File[];
	pdfs: File[];
	/** офисные документы (docx/xlsx/pptx): текст и таблицы разбираются без сети */
	office: File[];
	/** текстовые файлы: их содержимое доедет до промпта (с капами) */
	texts: File[];
	/** архивы: принимаются манифестом, распаковки в этой порции нет */
	archives: File[];
	/** известные бинарники (MZ/ELF и др.): манифест, без сырых байтов */
	binaries: File[];
	/** файлы, про которые нечего сказать — показать ошибку, не молчать */
	unsupported: File[];
}

type Bucket = keyof RoutedAttachmentFiles;

/** MIME файла: как есть, если известен; иначе по расширению из таблицы; иначе пустая строка */
export function resolveAttachmentMime(file: File): string {
	if (!UNKNOWN_MIME_TYPES.has(file.type)) {
		return file.type;
	}
	const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
	return EXTENSION_MIME[ext] ?? '';
}

const extensionOf = (name: string): string => {
	const dot = name.lastIndexOf('.');
	return dot < 0 ? '' : name.slice(dot + 1).toLowerCase();
};

const matches = (sample: Uint8Array, signature: Signature): boolean => {
	const offset = signature.offset ?? 0;
	if (sample.length < offset + signature.bytes.length) {
		return false;
	}
	for (let i = 0; i < signature.bytes.length; i++) {
		if (sample[offset + i] !== signature.bytes[i]) {
			return false;
		}
	}
	return true;
};

const hasPdfMagic = (sample: Uint8Array): boolean => matches(sample, { format: 'pdf', bytes: PDF_SIGNATURE });

/** RIFF....WEBP проверяется отдельно: RIFF общий у wav/avi, расширению тут верить нельзя */
const hasWebpMagic = (sample: Uint8Array): boolean => sample.length >= 12
	&& matches(sample, { format: 'riff', bytes: [0x52, 0x49, 0x46, 0x46] })
	&& sample[8] === 0x57 && sample[9] === 0x45 && sample[10] === 0x42 && sample[11] === 0x50;

/** Строгий UTF-8: невалидный байт — не текст. Обрезанный на границе символа хвост сэмпла допускается */
function decodeUtf8Strict(bytes: Uint8Array, allowTrimmedTail: boolean): string | undefined {
	const attempts = allowTrimmedTail ? [0, 1, 2, 3] : [0];
	for (const drop of attempts) {
		if (drop >= bytes.length) {
			break;
		}
		const slice = drop === 0 ? bytes : bytes.subarray(0, bytes.length - drop);
		try {
			return new TextDecoder('utf-8', { fatal: true }).decode(slice);
		} catch {
			// сэмпл кончился посреди символа — пробуем без хвоста
		}
	}
	return undefined;
}

/** Текст ли это: BOM UTF-16LE либо строгий UTF-8 без управляющих байтов */
function looksLikeText(sample: Uint8Array, truncated: boolean): boolean {
	if (sample.length === 0) {
		return false;
	}
	const hasUtf8Bom = sample.length >= 3 && sample[0] === 0xEF && sample[1] === 0xBB && sample[2] === 0xBF;
	const hasUtf16Bom = sample.length >= 2 && sample[0] === 0xFF && sample[1] === 0xFE;
	if (hasUtf16Bom) {
		const body = sample.subarray(2, truncated ? 2 + ((sample.length - 2) & ~1) : sample.length);
		const decoded = stripAnsiEscapeSequences(new TextDecoder('utf-16le').decode(body));
		return !DISALLOWED_CONTROLS.test(decoded);
	}
	const decoded = decodeUtf8Strict(hasUtf8Bom ? sample.subarray(3) : sample, truncated);
	return decoded !== undefined && !DISALLOWED_CONTROLS.test(stripAnsiEscapeSequences(decoded));
}

interface Classification {
	readonly bucket: Bucket;
	/** MIME, который должен увидеть downstream (для images/pdfs) */
	readonly mime?: string;
}

/** Решение по одному файлу: сначала содержимое, потом тип/расширение, в конце — unsupported */
function classify(file: File, sample: Uint8Array, truncated: boolean, mime: string): Classification {
	// 0. Офисные документы — те же zip, но разбираются как документ, а не как архив
	if (matches(sample, { format: 'zip', bytes: [0x50, 0x4B, 0x03, 0x04] })) {
		if (officeDocumentKindFromFilename(file.name) !== undefined || isOfficeZip(sample)) {
			return { bucket: 'office' };
		}
	}

	// 1. Архивы и бинарники по сигнатуре: содержимое сильнее расширения
	for (const signature of ARCHIVE_SIGNATURES) {
		if (matches(sample, signature)) {
			return { bucket: 'archives' };
		}
	}
	for (const signature of BINARY_SIGNATURES) {
		if (matches(sample, signature)) {
			return { bucket: 'binaries' };
		}
	}

	// 2. Изображения и PDF: сигнатура тоже сильнее расширения
	if (hasPdfMagic(sample)) {
		return { bucket: 'pdfs', mime: 'application/pdf' };
	}
	for (const signature of IMAGE_SIGNATURES) {
		if (matches(sample, signature)) {
			return { bucket: 'images', mime: signature.mime };
		}
	}
	if (hasWebpMagic(sample)) {
		return { bucket: 'images', mime: 'image/webp' };
	}

	// 3. Текст по содержимому
	if (looksLikeText(sample, truncated)) {
		return { bucket: 'texts' };
	}

	// 4. Объявленный тип: изображения и PDF идут как раньше
	if (mime.startsWith('image/')) {
		return { bucket: 'images', mime };
	}
	if (mime === 'application/pdf') {
		return { bucket: 'pdfs', mime };
	}

	// 5. Подсказка по расширению — когда содержимое ничего не сказало
	const ext = extensionOf(file.name);
	if (TEXT_EXTENSIONS.has(ext)) {
		return { bucket: 'texts' };
	}
	if (ARCHIVE_EXTENSIONS.has(ext)) {
		return { bucket: 'archives' };
	}

	return { bucket: 'unsupported' };
}

async function readSample(file: File): Promise<{ sample: Uint8Array; truncated: boolean }> {
	const truncated = file.size > ATTACHMENT_SNIFF_BYTES;
	const buffer = await file.slice(0, ATTACHMENT_SNIFF_BYTES).arrayBuffer();
	return { sample: new Uint8Array(buffer), truncated };
}

/**
 * Единый вход для drop и скрепки: раскладывает файлы по обработчикам, не теряя неподдержанные.
 * Асинхронный, потому что решение принимается по первым 8 KiB содержимого.
 */
export async function routeAttachmentFiles(files: File[]): Promise<RoutedAttachmentFiles> {
	const result: RoutedAttachmentFiles = { images: [], pdfs: [], office: [], texts: [], archives: [], binaries: [], unsupported: [] };
	for (const file of files) {
		const { sample, truncated } = await readSample(file);
		const mime = resolveAttachmentMime(file);
		const { bucket, mime: resolvedMime } = classify(file, sample, truncated, mime);
		if (bucket === 'images' || bucket === 'pdfs') {
			// File с восстановленным MIME, чтобы downstream-цепочка (validate/process/submit) видела тип
			const target = resolvedMime ?? mime;
			result[bucket].push(target === file.type
				? file
				: new File([file], file.name, { type: target, lastModified: file.lastModified }));
		} else {
			result[bucket].push(file);
		}
	}
	return result;
}

/** Текст видимой ошибки для неподдержанных файлов (русский, с именами) */
export function unsupportedAttachmentsMessage(files: File[]): string {
	const names = files.map(f => f.name).join(', ');
	return `Неподдерживаемый тип файла: ${names}. Прикреплять можно изображения (PNG, JPEG, WebP, GIF, SVG) и PDF, текстовые файлы (код, .md, .log, .ini и другие), офисные документы Word/Excel/PowerPoint (docx, xlsx, pptx) и архивы (zip, 7z, rar, tar, gzip)`;
}
