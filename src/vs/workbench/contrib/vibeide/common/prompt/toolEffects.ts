/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ToolApprovalType } from '../toolsServiceTypes.js';

/** Наблюдаемые эффекты инструмента: согласие и MCP-аннотации выводятся только из них. */
export interface IToolEffects {
	readonly writes?: boolean;
	readonly process?: boolean;
	readonly network?: boolean;
	readonly executesUntrustedCode?: boolean;
	readonly idempotent?: boolean;
}

export type IToolAnnotations = {
	readonly readOnlyHint: boolean;
	readonly destructiveHint: boolean;
	readonly idempotentHint: boolean;
	readonly openWorldHint: boolean;
};

export function toolApprovalTypeOf(effects: IToolEffects | undefined): ToolApprovalType | undefined {
	if (effects?.process) {
		return 'terminal';
	}
	return effects?.writes ? 'edits' : undefined;
}

export function toolAnnotationsOf(effects: IToolEffects | undefined): IToolAnnotations {
	return {
		readOnlyHint: !effects?.writes && !effects?.process,
		destructiveHint: !!effects?.writes || !!effects?.process,
		idempotentHint: effects?.idempotent ?? (!effects?.writes && !effects?.process),
		openWorldHint: !!effects?.network || !!effects?.executesUntrustedCode,
	};
}
