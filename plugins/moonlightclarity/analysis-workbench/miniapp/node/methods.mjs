// The Catalyst catalog as BLACKICE offers it: each step's title and the question it asks, one method per line.
import { readFileSync } from 'node:fs';

export const CATALYST_METHODS = JSON.parse(readFileSync(new URL('./methods.json', import.meta.url), 'utf8'));
