/** The speech model's folder (S21). On its own, so a launch can ask without loading the list of its files and their hashes. */
import { existsSync } from 'node:fs';
import { join } from 'node:path';

/** Whether the model is there: the last of its files, and its list of words. What's in them is checked as they're loaded (the engine's worker). */
export const hasModel = (folder: string): boolean => ['encoder.data', 'tokens.txt'].every((name) => existsSync(join(folder, name)));
