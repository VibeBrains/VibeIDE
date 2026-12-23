/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/


import * as assert from 'assert';
import { encodeBase64, VSBuffer } from '../../../../../base/common/buffer.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { chatImageAttachmentFromMcpImage, readImageDimensions, toChatImageMime, toResponseImageMime } from '../../common/mcpImageResult.js';
import { ImageData, ResponseImageTypes } from '../../common/mcpServiceTypes.js';

function png(width: number, height: number): Uint8Array {
	const bytes = new Uint8Array(33);
	bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
	bytes.set([0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52], 8);
	bytes[16] = (width >>> 24) & 0xff;
	bytes[17] = (width >>> 16) & 0xff;
	bytes[18] = (width >>> 8) & 0xff;
	bytes[19] = width & 0xff;
	bytes[20] = (height >>> 24) & 0xff;
	bytes[21] = (height >>> 16) & 0xff;
	bytes[22] = (height >>> 8) & 0xff;
	bytes[23] = height & 0xff;
	return bytes;
}

function gif(width: number, height: number): Uint8Array {
	const bytes = new Uint8Array(13);
	bytes.set([0x47, 0x49, 0x46, 0x38, 0x39, 0x61], 0);
	bytes[6] = width & 0xff;
	bytes[7] = (width >> 8) & 0xff;
	bytes[8] = height & 0xff;
	bytes[9] = (height >> 8) & 0xff;
	return bytes;
}

function jpeg(width: number, height: number): Uint8Array {
	const bytes = new Uint8Array(17);
	bytes.set([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08], 0);
	bytes[13] = (height >> 8) & 0xff;
	bytes[14] = height & 0xff;
	bytes[15] = (width >> 8) & 0xff;
	bytes[16] = width & 0xff;
	return bytes;
}

function webpLossless(width: number, height: number): Uint8Array {
	const bytes = new Uint8Array(25);
	bytes.set([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x4c, 0x05, 0, 0, 0, 0x2f], 0);
	const bits = ((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14);
	bytes[21] = bits & 0xff;
	bytes[22] = (bits >>> 8) & 0xff;
	bytes[23] = (bits >>> 16) & 0xff;
	bytes[24] = (bits >>> 24) & 0xff;
	return bytes;
}

function svg(width: number, height: number): Uint8Array {
	return VSBuffer.fromString(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"></svg>`).buffer;
}

function base64(bytes: Uint8Array): string {
	return encodeBase64(VSBuffer.wrap(bytes));
}

function image(bytes: Uint8Array, mimeType: ResponseImageTypes): ImageData {
	return { data: base64(bytes), mimeType };
}

suite('mcpImageResult — картинка из mcp_tool_result', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('MIME: нормализация и поддержка превью', () => {
		assert.deepStrictEqual([
			toResponseImageMime('IMAGE/PNG'),
			toResponseImageMime('image/jpeg; charset=binary'),
			toResponseImageMime('image/bmp'),
			toResponseImageMime('application/pdf'),
		], ['image/png', 'image/jpeg', 'image/bmp', undefined]);
		assert.deepStrictEqual([
			toChatImageMime('image/png'),
			toChatImageMime('image/jpeg'),
			toChatImageMime('image/gif'),
			toChatImageMime('image/webp'),
			toChatImageMime('image/svg+xml'),
			toChatImageMime('image/bmp'),
			toChatImageMime('image/tiff'),
			toChatImageMime('image/vnd.microsoft.icon'),
		], ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/svg+xml', undefined, undefined, undefined]);
	});

	test('размеры из заголовков PNG, GIF, JPEG, WebP, SVG', () => {
		const bytes = png(320, 200);
		assert.deepStrictEqual([
			readImageDimensions(bytes, 'image/png'),
			readImageDimensions(bytes, 'image/gif'),
			readImageDimensions(gif(64, 48), 'image/gif'),
			readImageDimensions(jpeg(1024, 768), 'image/jpeg'),
			readImageDimensions(webpLossless(50, 40), 'image/webp'),
			readImageDimensions(svg(120, 80), 'image/svg+xml'),
			readImageDimensions(new Uint8Array([1, 2, 3]), 'image/png'),
		], [
			{ width: 320, height: 200 },
			{ width: 0, height: 0 },
			{ width: 64, height: 48 },
			{ width: 1024, height: 768 },
			{ width: 50, height: 40 },
			{ width: 120, height: 80 },
			{ width: 0, height: 0 },
		]);
	});

	test('вложение для чата: байты, размеры, имя, id', () => {
		const bytes = png(16, 16);
		const result = chatImageAttachmentFromMcpImage(image(bytes, 'image/png'), { idPrefix: 'call_1', toolName: 'srv_screenshot', index: 0 });
		assert.ok(result);
		assert.deepStrictEqual(
			[result.id, result.filename, result.mimeType, result.width, result.height, result.size, Array.from(result.data)],
			['call_1:mcp-image:0', 'srv_screenshot-1.png', 'image/png', 16, 16, 33, Array.from(bytes)],
		);
	});

	test('неподдерживаемый MIME, пустой и битый base64 — undefined', () => {
		assert.deepStrictEqual([
			chatImageAttachmentFromMcpImage({ data: base64(png(1, 1)), mimeType: 'image/bmp' }, { idPrefix: 'x', toolName: 't' }),
			chatImageAttachmentFromMcpImage({ data: '', mimeType: 'image/png' }, { idPrefix: 'x', toolName: 't' }),
			chatImageAttachmentFromMcpImage({ data: '!!!', mimeType: 'image/png' }, { idPrefix: 'x', toolName: 't' }),
		], [undefined, undefined, undefined]);
	});
});
