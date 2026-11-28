/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Схема аргументов инструмента: одно место, где схема MCP-сервера становится нашими параметрами и обратно
 *
 * Схема уезжает модели в поле `tools` запроса, и по ней же типизируются значения вызова, написанного текстом
 * (`textToolCallFormats.ts` приводит их по объявленному типу)
 * Пока каждый параметр объявлялся строкой, массив сервера — `desk_create.links` — приходил строкой с JSON внутри:
 * сервер получал текст там, где ждал массив, и отказывал
 * Поэтому тип и тип элементов идут из схемы сервера как есть, а сборка схемы и разбор аргументов живут здесь,
 * а не в двух местах сразу
 *
 * Модуль чистый: без настроек, сервисов и транспорта
 */

/** Тип значения параметра так, как его объявляют схемы серверов */
export type ToolParamType = 'string' | 'number' | 'integer' | 'boolean' | 'object' | 'array';

/** Один параметр инструмента: описание для модели и, когда оно не строка, тип значения */
export interface IToolParamDeclaration {
	/** Описание параметра: у MCP — как его написал сервер */
	readonly description: string;
	/** Тип значения; нет — строка, как было у всех параметров до массивов */
	readonly type?: ToolParamType;
	/** Тип элементов; только при `type: 'array'` */
	readonly items?: ToolParamType;
}

/** Параметры инструмента по имени */
export type ToolParamDeclarations = { readonly [paramName: string]: IToolParamDeclaration };

/** Всё, что нужно схеме и разбору аргументов: объявленные параметры инструмента */
export interface IToolSchemaSource {
	readonly params: ToolParamDeclarations;
}

const TOOL_PARAM_TYPES: ReadonlySet<string> = new Set<ToolParamType>(['string', 'number', 'integer', 'boolean', 'object', 'array']);

function toolParamTypeOf(value: unknown): ToolParamType | undefined {
	return typeof value === 'string' && TOOL_PARAM_TYPES.has(value) ? value as ToolParamType : undefined;
}

/**
 * Объявление параметра из свойства схемы сервера
 *
 * Описание остаётся ровно тем, что увидит модель: прежний разбор отдавал его через `JSON.stringify`, и менять
 * это здесь значило бы переписать описания всех MCP-инструментов разом
 * Массив сохраняет свой тип и тип элементов — единственное, чего схеме не хватало для верного вызова
 * Остальные типы остаются строкой: их модель и раньше получала строкой, и это отдельная задача
 */
export function toolParamDeclarationOfProperty(property: unknown): IToolParamDeclaration {
	if (typeof property !== 'object' || property === null) {
		return { description: '' };
	}

	const schema = property as { description?: unknown; type?: unknown; items?: { type?: unknown } };
	const description = JSON.stringify(schema.description || '', null, 2) || '';
	if (toolParamTypeOf(schema.type) !== 'array') {
		return { description };
	}

	return { description, type: 'array', items: toolParamTypeOf(schema.items?.type) ?? 'string' };
}

/** Параметр в схеме запроса: тип, описание и элементы массива */
export interface IToolSchemaProperty {
	readonly description: string;
	readonly type: ToolParamType;
	readonly items?: { readonly type: ToolParamType };
}

/** Схема аргументов инструмента — то, что уезжает модели и типизирует написанный текстом вызов */
export interface IToolInputSchema {
	readonly type: 'object';
	readonly properties: { [paramName: string]: IToolSchemaProperty };
	readonly required?: string[];
}

/**
 * Схема аргументов инструмента: каждый параметр — своего типа, обязательность — по описанию
 *
 * Параметр без пометки «Optional» считается обязательным: без этого модели отвечали пустым `{}`
 * и падали на нашей же проверке
 */
export function toolInputSchemaOf(tool: IToolSchemaSource): IToolInputSchema {
	const properties: { [paramName: string]: IToolSchemaProperty } = {};
	const required: string[] = [];
	for (const paramName of Object.keys(tool.params)) {
		const declaration = tool.params[paramName];
		const type: ToolParamType = declaration.type ?? 'string';
		properties[paramName] = {
			description: declaration.description,
			type,
			...(type === 'array' ? { items: { type: declaration.items ?? 'string' } } : {}),
		};
		if (!declaration.description.trimStart().toLowerCase().startsWith('optional')) {
			required.push(paramName);
		}
	}
	return { type: 'object', properties, ...(required.length > 0 ? { required } : {}) };
}

/**
 * Аргументы вызова в том виде, в каком их ждёт сервер
 *
 * Массив остаётся массивом; строку с массивом внутри (`"[{…}]"`) разворачиваем обратно — так вызов приходит
 * от канала, который типа не знал, и отдать её серверу значит выполнить не тот вызов
 * Строка, которая не разбирается в массив, остаётся как есть: пустой массив вместо неё молча изменил бы смысл
 */
export function toolCallArgumentsOf(tool: IToolSchemaSource, args: { readonly [paramName: string]: unknown } | undefined): { [paramName: string]: unknown } {
	const out: { [paramName: string]: unknown } = {};
	if (!args) {
		return out;
	}
	for (const paramName of Object.keys(args)) {
		out[paramName] = toolCallArgumentOf(tool.params[paramName], args[paramName]);
	}
	return out;
}

function toolCallArgumentOf(declaration: IToolParamDeclaration | undefined, value: unknown): unknown {
	if (declaration?.type !== 'array' || typeof value !== 'string') {
		return value;
	}

	const trimmed = value.trim();
	if (!trimmed.startsWith('[')) {
		return value;
	}
	try {
		const parsed: unknown = JSON.parse(trimmed);
		return Array.isArray(parsed) ? parsed : value;
	} catch {
		return value;
	}
}
