/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ModelSelectionOptions } from './vibeideSettingsTypes.js';

/** Explicit reasoning choice of a role; an absent value inherits the Chat model's complete options. */
export type SubagentReasoningEffort = 'off' | 'low' | 'medium' | 'high' | 'max' | 'xhigh';

export const SUBAGENT_REASONING_EFFORTS: readonly SubagentReasoningEffort[] = ['off', 'low', 'medium', 'high', 'max', 'xhigh'];

export interface SubagentReasoningOptions {
	readonly options: ModelSelectionOptions | undefined;
	readonly source: 'role' | 'chat' | 'default';
}

/** Resolve once after vision routing: every hop of the role then uses the same reasoning options. */
export function subagentReasoningOptions(
	chatOptions: ModelSelectionOptions | undefined,
	roleEffort: SubagentReasoningEffort | null | undefined,
	roleReasoningSlider?: { type: 'budget_slider'; min: number; max: number; default: number } | { type: 'effort_slider'; values: string[]; default: string },
): SubagentReasoningOptions {
	if (!roleEffort) {
		const inheritedBudget = chatOptions?.reasoningBudget;
		const reasoningBudget = inheritedBudget !== undefined && roleReasoningSlider?.type === 'budget_slider'
			? Math.min(roleReasoningSlider.max, Math.max(roleReasoningSlider.min, inheritedBudget))
			: inheritedBudget;
		return { options: chatOptions ? { ...chatOptions, reasoningBudget } : undefined, source: chatOptions ? 'chat' : 'default' };
	}
	if (roleEffort === 'off') {
		return { options: { ...chatOptions, reasoningEnabled: false, reasoningEffort: undefined, reasoningBudget: undefined }, source: 'role' };
	}
	return {
		options: { ...chatOptions, reasoningEnabled: true, reasoningEffort: roleEffort, reasoningBudget: undefined },
		source: 'role',
	};
}
