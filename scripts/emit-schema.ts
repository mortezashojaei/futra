/**
 * Writes schema/scenario.schema.json from the zod schema, so the published JSON Schema can never
 * drift from what `parseScenario` accepts. A unit test fails when the committed file is stale.
 */
import { writeFileSync } from 'node:fs';
import { scenarioJsonSchema } from '../src/scenario/schema.js';

writeFileSync('schema/scenario.schema.json', `${JSON.stringify(scenarioJsonSchema(), null, 2)}\n`);
