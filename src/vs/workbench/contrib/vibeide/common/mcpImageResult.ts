/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/


import { decodeBase64, VSBuffer } from '../../../../base/common/buffer.js';
import { ChatImageAttachment } from './chatThreadServiceTypes.js';
import { ImageData, ResponseImageTypes } from './mcpServiceTypes.js';

const RESPONSE_IMAGE_MIMES: readonly ResponseImageTypes[] = [
	'image/png',
	'image/jpeg',
	'image/gif',
	'image/webp',
	'image/svg+xml',
	'image/bmp',
	'image/tiff',
	'image/vnd.microsoft.icon',
];

/** Normalizes a MIME type from an MCP image result into one of the `ResponseImageTypes` values. */
export function toResponseImageMime(value: string): ResponseImageTypes | undefined {
	const mime = value.split(';')[0].trim().toLowerCase();
	return RESPONSE_IMAGE_MIMES.find(m => m === mime);
}

/** MIME types the chat image preview can render (`ChatImageAttachment`). */
export function toChatImageMime(value: string): ChatImageAttachment['mimeType'] | undefined {
	const mime = toResponseImageMime(value);
	switch (mime) {
		case 'image/png':
		case 'image/jpeg':
		case 'image/gif':
		case 'image/webp':
		case 'image/svg+xml':
			return mime;
		default:
			return undefined;
	}
}

function readUint16BE(bytes: Uint8Array, offset: number): number {
	return (bytes[offset] << 8) | bytes[offset + 1];
}

function readUint16LE(bytes: Uint8Array, offset: number): number {
	return bytes[offset] | (bytes[offset + 1] << 8);
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
	return ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0;
}

function readUint32LE(bytes: Uint8Array, offset: number): number {
	return (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0;
}

function startsWithBytes(bytes: Uint8Array, offset: number, signature: readonly number[]): boolean {
	if (bytes.length < offset + signature.length) {
		return false;
	}
	return signature.every((b, i) => bytes[offset + i] === b);
}

function dimensionsOfPng(bytes: Uint8Array): { width: number; height: number } | undefined {
	if (bytes.length < 24 || !startsWithBytes(bytes, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
		return undefined;
	}
	return { width: readUint32BE(bytes, 16), height: readUint32BE(bytes, 20) };
}

function dimensionsOfGif(bytes: Uint8Array): { width: number; height: number } | undefined {
	if (bytes.length < 10 || !startsWithBytes(bytes, 0, [0x47, 0x49, 0x46, 0x38])) {
		return undefined;
	}
	return { width: readUint16LE(bytes, 6), height: readUint16LE(bytes, 8) };
}

function dimensionsOfJpeg(bytes: Uint8Array): { width: number; height: number } | undefined {
	if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
		return undefined;
	}
	let offset = 2;
	while (offset + 4 <= bytes.length) {
		if (bytes[offset] !== 0xff) {
			offset++;
			continue;
		}
		let marker = bytes[offset + 1];
		while (marker === 0xff && offset + 2 < bytes.length) {
			offset++;
			marker = bytes[offset + 1];
		}
		offset += 2;
		if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
			continue;
		}
		if (marker === 0xd9 || marker === 0xda) {
			break;
		}
		if (offset + 2 > bytes.length) {
			break;
		}
		const length = readUint16BE(bytes, offset);
		if (length < 2) {
			break;
		}
		const isSof = (marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) || (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf);
		if (isSof) {
			if (offset + 7 > bytes.length) {
				return undefined;
			}
			return { width: readUint16BE(bytes, offset + 5), height: readUint16BE(bytes, offset + 3) };
		}
		offset += length;
	}
	return undefined;
}

function dimensionsOfWebp(bytes: Uint8Array): { width: number; height: number } | undefined {
	if (bytes.length < 16 || !startsWithBytes(bytes, 0, [0x52, 0x49, 0x46, 0x46]) || !startsWithBytes(bytes, 8, [0x57, 0x45, 0x42, 0x50])) {
		return undefined;
	}
	if (startsWithBytes(bytes, 12, [0x56, 0x50, 0x38, 0x58]) && bytes.length >= 30) {
		const width = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16));
		const height = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16));
		return { width, height };
	}
	if (startsWithBytes(bytes, 12, [0x56, 0x50, 0x38, 0x20]) && bytes.length >= 30 && startsWithBytes(bytes, 23, [0x9d, 0x01, 0x2a])) {
		return { width: readUint16LE(bytes, 26) & 0x3fff, height: readUint16LE(bytes, 28) & 0x3fff };
	}
	if (startsWithBytes(bytes, 12, [0x56, 0x50, 0x38, 0x4c]) && bytes.length >= 25 && bytes[20] === 0x2f) {
		const bits = readUint32LE(bytes, 21);
		return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
	}
	return undefined;
}

function dimensionsOfSvg(bytes: Uint8Array): { width: number; height: number } | undefined {
	const text = VSBuffer.wrap(bytes).toString();
	const tag = /<svg\b[^>]*>/i.exec(text)?.[0];
	if (!tag) {
		return undefined;
	}
	const width = /\bwidth\s*=\s*["']\s*(\d+(?:\.\d+)?)/i.exec(tag);
	const height = /\bheight\s*=\s*["']\s*(\d+(?:\.\d+)?)/i.exec(tag);
	if (width && height) {
		return { width: Math.round(Number(width[1])), height: Math.round(Number(height[1])) };
	}
	const viewBox = /\bviewBox\s*=\s*["']\s*[-\d.]+\s+[-\d.]+\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)/i.exec(tag);
	if (viewBox) {
		return { width: Math.round(Number(viewBox[1])), height: Math.round(Number(viewBox[2])) };
	}
	return undefined;
}

/** Reads pixel dimensions from the image header; `{ width: 0, height: 0 }` when the format is unknown or truncated. */
export function readImageDimensions(bytes: Uint8Array, mimeType: ChatImageAttachment['mimeType']): { width: number; height: number } {
	let size: { width: number; height: number } | undefined;
	switch (mimeType) {
		case 'image/png':
			size = dimensionsOfPng(bytes);
			break;
		case 'image/jpeg':
			size = dimensionsOfJpeg(bytes);
			break;
		case 'image/gif':
			size = dimensionsOfGif(bytes);
			break;
		case 'image/webp':
			size = dimensionsOfWebp(bytes);
			break;
		case 'image/svg+xml':
			size = dimensionsOfSvg(bytes);
			break;
	}
	return size ?? { width: 0, height: 0 };
}

const EXTENSIONS: Record<ChatImageAttachment['mimeType'], string> = {
	'image/png': 'png',
	'image/jpeg': 'jpg',
	'image/gif': 'gif',
	'image/webp': 'webp',
	'image/svg+xml': 'svg',
};

function filenameFor(toolName: string, index: number, mimeType: ChatImageAttachment['mimeType']): string {
	const base = toolName.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '') || 'mcp_image';
	return `${base}-${index + 1}.${EXTENSIONS[mimeType]}`;
}

/**
 * Turns an MCP `image` tool result into a chat attachment (the same shape user attachments use,
 * so the thread store and the image preview renderer accept it as is).
 * Returns `undefined` for unsupported MIME types (bmp, tiff, ico), empty or malformed base64.
 */
export function chatImageAttachmentFromMcpImage(image: ImageData, options: { idPrefix: string; toolName: string; index?: number }): ChatImageAttachment | undefined {
	const mimeType = toChatImageMime(image.mimeType);
	if (!mimeType || typeof image.data !== 'string') {
		return undefined;
	}
	const encoded = image.data.replace(/\s+/g, '');
	if (!encoded) {
		return undefined;
	}
	let data: Uint8Array;
	try {
		data = decodeBase64(encoded).buffer;
	} catch {
		return undefined;
	}
	if (data.length === 0) {
		return undefined;
	}
	const index = options.index ?? 0;
	const { width, height } = readImageDimensions(data, mimeType);
	return {
		id: `${options.idPrefix}:mcp-image:${index}`,
		data,
		mimeType,
		filename: filenameFor(options.toolName, index, mimeType),
		width,
		height,
		size: data.length,
	};
}
