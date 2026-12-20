// How a plugin package and its user use @misskey-dev/summaly/plugin.
// Checked against built/plugin.d.ts and built/index.d.ts by `pnpm typecheck:compat`.
import { defineSummalyPlugin } from '../../built/plugin.js';
import type { SummalyPlugin, SummalyPluginContext, Summary } from '../../built/plugin.js';
import type { SummalyResult } from '../../built/index.js';

type ApiResponse = { title: string; text: string };

// A plugin package: `export default defineSummalyPlugin({ ... })`
const examplePlugin: SummalyPlugin = defineSummalyPlugin({
	name: 'example',
	test: url => url.hostname === 'example.com',
	summarize: async ({ url, fetch, options }) => {
		if (url.pathname === '/') {
			// Leave the top page to the generic rules.
			return null;
		}
		const api = (await fetch(`/api${url.pathname}`, { headers: { accept: 'application/json' } })).json() as ApiResponse;

		return { title: api.title, description: api.text, sitename: options.lang === 'ja' ? '例' : 'Example' };
	},
});

// A plugin built on the generic rules
export const genericPlugin = defineSummalyPlugin({
	name: 'generic',
	test: url => url.hostname.endsWith('.example.net'),
	summarize: async (ctx: SummalyPluginContext): Promise<Summary> => {
		const page = await ctx.fetchPage(ctx.url, { followRedirects: true });
		const summary = await ctx.summarizePage(page);

		return { ...summary, sitename: 'Example Net' };
	},
});

// A plugin that only adjusts the summary, whoever made it
export const transformPlugin = defineSummalyPlugin({
	name: 'transform',
	test: url => url.hostname.endsWith('.example.org'),
	transform: async (summary: Summary, { url }: SummalyPluginContext): Promise<Summary> => ({
		...summary,
		sitename: summary.sitename ?? url.hostname,
	}),
});

// A plugin's own tests call the hooks it defined without checking that they are there.
export async function testPlugins(ctx: SummalyPluginContext, summary: Summary): Promise<void> {
	await genericPlugin.summarize(ctx);
	await transformPlugin.transform(summary, ctx);
	// @ts-expect-error -- transformPlugin has no summarize
	await transformPlugin.summarize(ctx);

	// A plugin typed as SummalyPlugin may have either.
	const plugin: SummalyPlugin = transformPlugin;

	// @ts-expect-error -- possibly undefined
	await plugin.transform(summary, ctx);
	await plugin.transform?.(summary, ctx);
}

// The plugin's user
export async function summarizeWithPlugins(url: string): Promise<SummalyResult> {
	const { summaly } = await import('../../built/index.js');

	return summaly(url, { plugins: [examplePlugin, genericPlugin, transformPlugin] });
}
