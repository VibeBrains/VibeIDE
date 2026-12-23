/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Generates `modelCouncilData.generated.ts`: benchmark orientations for the council of models from the shared
 * `.vibe` set (`.vibe-defaults/testVectors/modelCouncil.json`), embedded in the build.
 *
 * WHY EMBEDDED AND NOT SEEDED: `products.json` of the set addresses the file to no product — the product reads
 * it from the build, and a project gets no copy. The table is a reference for the council prompt and report,
 * not a project setting.
 *
 * The build refuses a table the product could not use: `common/modelCouncilOrientations.ts` parses it here with
 * the same code the IDE runs.
 *
 * Run: `npm run gen:model-council` (part of `gen:all`, which `precompile` runs before every compile).
 */

// `scripts/package.json` pins CommonJS, so this file uses require() like its neighbours.
const fs: typeof import('fs') = require('fs');
const path: typeof import('path') = require('path');

const ROOT = path.join(__dirname, '..');
const SOURCE = path.join(ROOT, '.vibe-defaults', 'testVectors', 'modelCouncil.json');
const OUT_FILE = path.join(ROOT, 'src', 'vs', 'workbench', 'contrib', 'vibeide', 'common', 'modelCouncilData.generated.ts');
// Imports nothing and uses only syntax Node can strip: the build reads the table with the code the IDE runs
const { parseCouncilOrientations } = require('../src/vs/workbench/contrib/vibeide/common/modelCouncilOrientations.ts') as typeof import('../src/vs/workbench/contrib/vibeide/common/modelCouncilOrientations.js');

let text: string;
try {
	text = fs.readFileSync(SOURCE, 'utf8').replace(/\r\n/g, '\n');
} catch (error) {
	console.error(`[gen-model-council] cannot read ${path.relative(ROOT, SOURCE)}: ${error instanceof Error ? error.message : String(error)} — is the .vibe-defaults submodule checked out?`);
	process.exit(1);
}
const { problems } = parseCouncilOrientations(text);
if (problems.length > 0) {
	console.error(`[gen-model-council] the orientations table cannot ship:\n  ${problems.join('\n  ')}`);
	process.exit(1);
}

const banner = `/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
/* eslint-disable */
// AUTO-GENERATED from .vibe-defaults/testVectors/modelCouncil.json — DO NOT EDIT BY HAND.
// Edit the table in the VibeBrains set; \`npm run gen:model-council\` (part of \`gen:all\`, run by
// \`precompile\`) regenerates this file.

/** The shared table of benchmark orientations for the model council, JSON, as the set ships it. */
export const MODEL_COUNCIL_ORIENTATIONS_JSON: string = ${JSON.stringify(text)};
`;

fs.writeFileSync(OUT_FILE, banner, 'utf8');
console.log(`[gen-model-council] wrote ${Math.round(text.length / 1024)} KB → ${path.relative(ROOT, OUT_FILE)}`);
