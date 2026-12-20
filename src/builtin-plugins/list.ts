import type { SummalyPlugin } from '@/plugin/define.js';
import { amazon } from './amazon.js';
import { bluesky } from './bluesky.js';
import { branchioDeeplinks } from './branchio-deeplinks.js';
import { twitter } from './twitter.js';
import { wikipedia } from './wikipedia.js';
import { youtube } from './youtube.js';

/**
 * Built-in plugins. Their `summarize` is tried after the caller's plugins (the first whose `test()` matches is used);
 * their `transform` runs before the caller's.
 */
export const builtinPlugins: readonly SummalyPlugin[] = Object.freeze([
	amazon,
	bluesky,
	wikipedia,
	branchioDeeplinks,
	youtube,
	twitter,
]);

export const builtinPluginNames: readonly string[] = Object.freeze(builtinPlugins.map(plugin => plugin.name));
