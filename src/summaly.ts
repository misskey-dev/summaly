import { buildRequestKey } from '@/cache/key.js';
import { type CoalesceDeps, runCoalesced } from '@/cache/run.js';
import { type ScrapeContext, createScrapeContext, fetchWithContext, fixOptions } from '@/context.js';
import { type Page, pageRequest, scrapeGeneral, summarizePage, toPage } from '@/extract/general.js';
import { sanitizeUrls } from '@/extract/urls.js';
import { privateIpAllowedByEnv } from '@/http/address-guard.js';
import { GuardedAgentPool } from '@/http/agent-pool.js';
import { completeSummary, createPluginContext } from '@/plugin/context.js';
import { assertPlugins } from '@/plugin/define.js';
import { builtinPluginNames, builtinPlugins } from '@/builtin-plugins/list.js';
import type { SummalyPlugin } from '@/plugin/define.js';
import type { Summary, SummalyOptions, SummalyResult } from '@/types.js';

/**
 * A summaly function with its own connection pool (see createSummaly).
 */
export type SummalyInstance = {
	(url: string, options?: SummalyOptions): Promise<SummalyResult>;
	/**
	 * Refuses new calls, waits for the calls in progress to settle, then destroys the instance's connections.
	 * The `cache` and `coordinator` it was given are left alone. Calling it again returns the same promise.
	 */
	close(): Promise<void>;
	/** Same as `close()`, for `await using`. */
	[Symbol.asyncDispose](): Promise<void>;
};

/** Merged under the options of every call. Not exported: changing it would change every later call. */
const DEFAULT_OPTIONS: Readonly<SummalyOptions> = Object.freeze({
	lang: null,
	followRedirects: true,
});

/**
 * Creates a summaly function with its own connection pool. Options given per call are merged over `base`.
 * Calls of one instance with the same `allowedPrivateNetworks` reuse each other's idle connections for a short time
 * (see GuardedAgentPool); separate instances never share connections. `close()` destroys them.
 *
 * Results are cached and in-flight calls shared only through a `cache` / `coordinator` given in `base` or per call
 * (`false` per call turns off the one in `base`).
 * @throws {TypeError} when `base.plugins` holds something not made by defineSummalyPlugin, or two plugins with one name
 */
export function createSummaly(base: SummalyOptions = {}): SummalyInstance {
	assertPlugins(base.plugins, builtinPluginNames);
	const agentPool = new GuardedAgentPool();
	const inFlight = new Set<Promise<unknown>>();
	let closing: Promise<void> | undefined;

	const summarize = (url: string, options: SummalyOptions = {}): Promise<SummalyResult> => {
		if (closing !== undefined) {
			return Promise.reject(new Error('This summaly instance is closed'));
		}
		// Fixed when the call starts: the summary key, the transport and the favicon check keys are all built from
		// these, whatever the caller or the environment changes while the call runs.
		const opts = fixOptions({
			...DEFAULT_OPTIONS,
			...base,
			...options,
		});

		try {
			assertPlugins(opts.plugins, builtinPluginNames);
		} catch (error) {
			return Promise.reject(error);
		}
		const allowPrivateIp = privateIpAllowedByEnv();
		const cache = options.cache ?? base.cache;
		const coordinator = options.coordinator ?? base.coordinator;
		const deps: CoalesceDeps = {
			cache: cache === undefined || cache === false ? null : cache,
			coordinator: coordinator === undefined || coordinator === false ? null : coordinator,
		};

		const promise = runCoalesced(
			deps,
			() => buildRequestKey(url, opts, allowPrivateIp),
			() => summarizeUncached(url, opts, deps, allowPrivateIp, agentPool),
		);
		const forget = () => {
			inFlight.delete(promise);
		};

		inFlight.add(promise);
		promise.then(forget, forget);

		return promise;
	};

	const close = (): Promise<void> => {
		closing ??= (async () => {
			await Promise.allSettled(inFlight);
			agentPool.destroy();
		})();

		return closing;
	};

	return Object.assign(summarize, { close, [Symbol.asyncDispose]: close });
}

let defaultInstance: SummalyInstance | undefined;

/**
 * Summarize an web page. Uses an instance of createSummaly made on the first call.
 */
export const summaly = (url: string, options?: SummalyOptions): Promise<SummalyResult> => {
	defaultInstance ??= createSummaly();

	return defaultInstance(url, options);
};

/**
 * The whole summary without caching or sharing it: final URL, plugin match, scraping, transforms.
 * `deps` is handed on for the favicon checks, whose results are cached and shared across summaries.
 * `allowPrivateIp` is the value the summary key was built with, so the transport uses it too.
 * `agentPool` is the summarizer's connection pool.
 */
async function summarizeUncached(
	url: string,
	opts: SummalyOptions,
	deps: CoalesceDeps,
	allowPrivateIp: boolean,
	agentPool: GuardedAgentPool,
): Promise<SummalyResult> {
	const ctx = createScrapeContext(opts, deps, allowPrivateIp, agentPool);

	// The requests of this call share the transport's connections. Guarded connections that completed their responses
	// stay idle in the summarizer's pool for later calls; proxy connections end with the call (see Transport#close).
	try {
		// The caller's plugins first, so that they can take over URLs a built-in plugin would summarize.
		const summarizers = [...opts.plugins ?? [], ...builtinPlugins].filter(plugin => plugin.summarize !== undefined);
		const { url: actualUrl, page } = ctx.options.followRedirects ? await followRedirects(ctx, url, summarizers) : { url, page: null };
		const target = new URL(actualUrl);

		const custom = (opts.plugins ?? []).filter(plugin => plugin.test(target));
		const builtin = builtinPlugins.filter(plugin => plugin.test(target));

		const summarizer = [...custom, ...builtin].find(plugin => plugin.summarize !== undefined);
		const result = summarizer?.summarize ? await summarizer.summarize(createPluginContext(ctx, target)) : null;
		// A plugin returning null hands the URL over to the generic rules.
		let summary: Summary = result != null ? completeSummary(result) :
			page ? await summarizePage(ctx, target, page) :
			await scrapeGeneral(ctx, target);

		// The caller's transforms last, so that they can adjust what a built-in plugin did.
		for (const { name, transform } of [...builtin, ...custom]) {
			if (transform) {
				summary = checkTransformed(name, await transform(summary, createPluginContext(ctx, target)));
			}
		}

		// After the transforms, so that no plugin can put a `javascript:` URL in the result.
		return { ...sanitizeUrls(summary), url: actualUrl };
	} finally {
		ctx.transport.close();
	}
}

/** The result of a plugin's `transform`, with the fields it left out filled in. Rejects one that is not an object. */
function checkTransformed(name: string, result: unknown): Summary {
	if (typeof result !== 'object' || result === null) {
		throw new TypeError(`Plugin ${name}: transform() must return a summary`);
	}

	return completeSummary(result as Partial<Summary>);
}

/**
 * Finds the final URL of `url`, and gets the page on the way when no plugin summarizes it.
 * - When one of `summarizers` takes `url` itself, a HEAD finds the final URL, so that a plugin that reads an API
 *   instead of the page never has the page fetched.
 * - Otherwise the page is fetched with GET right away, and the response at the end of the redirects is the page to
 *   summarize: one request less than a HEAD and then a GET. When one of `summarizers` takes the final URL, the body is
 *   dropped unread whatever its status, as the plugin fetches what it needs itself. A failed GET fails the summary.
 */
async function followRedirects(ctx: ScrapeContext, url: string, summarizers: readonly SummalyPlugin[]): Promise<{ url: string; page: Page | null }> {
	const requested = new URL(url);

	if (summarizers.some(plugin => plugin.test(requested))) {
		return { url: await resolveFinalUrl(ctx, url), page: null };
	}
	const res = await fetchWithContext(ctx, {
		...pageRequest(ctx, url),
		onFinalUrl: finalUrl => (summarizers.some(plugin => plugin.test(finalUrl)) ? 'drop' : undefined),
	});

	return { url: res.url, page: res.dropped ? null : toPage(res) };
}

/**
 * Follows redirects with HEAD to find the page's final URL. Falls back to `url` on any failure.
 * Goes through the context's transport, so every hop is checked against the private IP guard.
 */
async function resolveFinalUrl(ctx: ScrapeContext, url: string): Promise<string> {
	try {
		const res = await fetchWithContext(ctx, {
			url,
			method: 'HEAD',
			headers: {
				'accept': 'text/html,application/xhtml+xml',
				'accept-language': ctx.options.lang ?? undefined,
			},
			followRedirects: true,
			// No size or content-length checks: a HEAD has no body.
			contentLengthLimit: Number.POSITIVE_INFINITY,
			contentLengthRequired: false,
		});

		return res.url;
	} catch {
		return url;
	}
}
