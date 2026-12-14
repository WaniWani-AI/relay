import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pageFormat } from "../src/agent-page";
import type { ServeAgentPageOptions } from "../src/index";
import { RELAY_VERSION } from "../src/version";
import {
	API_URL,
	freshRelay,
	type Handler,
	hang,
	INGEST_TOKEN,
	KEY,
	stubFetch,
} from "./helpers";

const RULES_URL = `${API_URL}/api/v2/agent-traffic/serve/${INGEST_TOKEN}/rules`;
const PAGES_URL = `${API_URL}/api/v2/agent-traffic/serve/${INGEST_TOKEN}/pages`;
const HOST = "www.example.com";
const PRICING_URL = `${PAGES_URL}/${HOST}/pricing`;
const REQUEST_CONTEXT = Symbol.for("@vercel/request-context");
const T0 = new Date("2026-11-03T00:00:00.000Z").getTime();

function siteRules(overrides: Record<string, unknown> = {}) {
	return {
		version: 1,
		pagesUrl: PAGES_URL,
		userAgentTokens: ["chatgpt-user", "claude-user"],
		deadlines: { headersMs: 50, bodyMs: 50 },
		maxBodyBytes: 16,
		sites: [
			{
				hostname: HOST,
				agentPages: { enabled: true, paths: ["/pricing", "/products/*"] },
			},
		],
		...overrides,
	};
}

const rulesAnswer =
	(data: unknown = siteRules()): Handler =>
	() =>
		Response.json({ success: true, message: "success", data });

const page =
	(body = "# Pricing", contentType = "text/markdown; charset=utf-8"): Handler =>
	() =>
		new Response(body, { headers: { "content-type": contentType } });

function streamOf(chunks: string[], end = true): ReadableStream<Uint8Array> {
	const encoder = new TextEncoder();
	return new ReadableStream({
		start(controller) {
			for (const chunk of chunks) {
				controller.enqueue(encoder.encode(chunk));
			}
			if (end) {
				controller.close();
			}
		},
	});
}

function agentPageRequest(
	path = "/pricing",
	init: { method?: string; headers?: Record<string, string> } = {},
) {
	return new Request(`https://${HOST}${path}`, {
		method: init.method ?? "GET",
		headers: {
			"user-agent": "Mozilla/5.0 (compatible; ChatGPT-User/1.0)",
			...init.headers,
		},
	});
}

async function setup(
	routes: Record<string, Handler> = {
		[RULES_URL]: rulesAnswer(),
		[PRICING_URL]: page(),
	},
) {
	const relay = await freshRelay();
	const stub = stubFetch(routes);
	const serve = (
		request: Request = agentPageRequest(),
		options: ServeAgentPageOptions = {},
	) => relay.serveAgentPage(request, { key: KEY, apiUrl: API_URL, ...options });
	const urls = () => stub.calls.map((call) => call.url);
	return { ...stub, relay, serve, urls };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
	vi.stubEnv("WANIWANI_AGENT_TRAFFIC_KEY", "");
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
	Reflect.deleteProperty(globalThis, REQUEST_CONTEXT);
});

describe("serveAgentPage: a hit", () => {
	it("serves the stored page with the agent page headers", async () => {
		const { serve } = await setup();
		const response = await serve();
		expect(response?.status).toBe(200);
		expect(await response?.text()).toBe("# Pricing");
		const headers: Record<string, string> = {};
		response?.headers.forEach((value, name) => {
			headers[name] = value;
		});
		expect(headers).toEqual({
			"content-type": "text/markdown; charset=utf-8",
			"x-waniwani-agent-page": "hit",
			"cache-control": "private, no-store",
			vary: "user-agent, accept",
		});
	});

	it("asks for HTML when the agent sends no Accept header and names the relay version", async () => {
		const { serve, calls } = await setup();
		await serve();
		const headers = new Headers(
			calls.find((call) => call.url === PRICING_URL)?.init?.headers,
		);
		expect(headers.get("accept")).toBe("text/html");
		expect(headers.get("x-waniwani-relay")).toBe(RELAY_VERSION);
	});

	it("keeps the query string, and drops the trailing slash and the fragment, in the page URL", async () => {
		const { serve, urls } = await setup({
			[RULES_URL]: rulesAnswer(),
			[`${PRICING_URL}?plan=team`]: page(),
		});
		const response = await serve(agentPageRequest("/pricing/?plan=team#top"));
		expect(response?.status).toBe(200);
		expect(urls()).toContain(`${PRICING_URL}?plan=team`);
	});

	it("answers HEAD with the same headers and no body", async () => {
		const { serve } = await setup();
		const response = await serve(
			agentPageRequest("/pricing", { method: "HEAD" }),
		);
		expect(response?.status).toBe(200);
		expect(response?.body).toBeNull();
		expect(response?.headers.get("content-type")).toBe(
			"text/markdown; charset=utf-8",
		);
		expect(response?.headers.get("x-waniwani-agent-page")).toBe("hit");
		expect(response?.headers.get("cache-control")).toBe("private, no-store");
		expect(response?.headers.get("vary")).toBe("user-agent, accept");
	});

	it("serves a body of exactly the cap", async () => {
		const { serve } = await setup({
			[RULES_URL]: rulesAnswer(),
			[PRICING_URL]: page("x".repeat(16)),
		});
		expect(await (await serve())?.text()).toBe("x".repeat(16));
	});

	it("reads the key from the environment", async () => {
		vi.stubEnv("WANIWANI_AGENT_TRAFFIC_KEY", KEY);
		const { relay } = await setup();
		const response = await relay.serveAgentPage(agentPageRequest(), {
			apiUrl: API_URL,
		});
		expect(response?.status).toBe(200);
	});
});

describe("serveAgentPage: falls through before any fetch", () => {
	it("returns null without a key", async () => {
		const { relay, fetchMock } = await setup();
		expect(
			await relay.serveAgentPage(agentPageRequest(), { apiUrl: API_URL }),
		).toBeNull();
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("returns null for a malformed key", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const { serve, fetchMock } = await setup();
		expect(await serve(agentPageRequest(), { key: "nope" })).toBeNull();
		expect(fetchMock).not.toHaveBeenCalled();
		warn.mockRestore();
	});

	it("returns null for an unknown region", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const { relay, fetchMock } = await setup();
		const options: ServeAgentPageOptions = {
			key: KEY,
			// @ts-expect-error an unknown region from untyped config
			region: "mars",
		};
		expect(await relay.serveAgentPage(agentPageRequest(), options)).toBeNull();
		expect(fetchMock).not.toHaveBeenCalled();
		warn.mockRestore();
	});

	it.each(["POST", "PUT", "DELETE", "OPTIONS"])(
		"returns null for %s",
		async (method) => {
			const { serve, fetchMock } = await setup();
			expect(await serve(agentPageRequest("/pricing", { method }))).toBeNull();
			expect(fetchMock).not.toHaveBeenCalled();
		},
	);

	it("returns null for the renderer's own request without fetching the page", async () => {
		const { serve, urls } = await setup();
		expect(
			await serve(
				agentPageRequest("/pricing", { headers: { "x-waniwani-render": "1" } }),
			),
		).toBeNull();
		expect(urls()).toEqual([RULES_URL]);
	});
});

describe("serveAgentPage: the rules file", () => {
	it("calls the rules route of the org token", async () => {
		const { serve, urls } = await setup();
		await serve();
		expect(urls()[0]).toBe(RULES_URL);
	});

	it.each([
		["a 500", () => new Response("nope", { status: 500 })],
		["a network failure", () => Promise.reject(new TypeError("fetch failed"))],
		["invalid JSON", () => new Response("{", { status: 200 })],
		["no envelope", () => Response.json(siteRules())],
		["version 2", rulesAnswer(siteRules({ version: 2 }))],
		["no pagesUrl", rulesAnswer(siteRules({ pagesUrl: undefined }))],
		["no deadlines", rulesAnswer(siteRules({ deadlines: null }))],
		[
			"a zero deadline",
			rulesAnswer(siteRules({ deadlines: { headersMs: 0, bodyMs: 50 } })),
		],
		["a missing cap", rulesAnswer(siteRules({ maxBodyBytes: "16" }))],
		["sites as an object", rulesAnswer(siteRules({ sites: {} }))],
		[
			"a site without paths",
			rulesAnswer(
				siteRules({
					sites: [{ hostname: HOST, agentPages: { enabled: true } }],
				}),
			),
		],
		[
			"enabled as a string",
			rulesAnswer(
				siteRules({
					sites: [
						{ hostname: HOST, agentPages: { enabled: "yes", paths: ["*"] } },
					],
				}),
			),
		],
	])("returns null on %s and never fetches a page", async (_name, handler) => {
		const { serve, urls } = await setup({
			[RULES_URL]: handler,
			[PRICING_URL]: page(),
		});
		expect(await serve()).toBeNull();
		expect(urls()).toEqual([RULES_URL]);
	});

	it("returns null for a host the rules do not list", async () => {
		const { serve, urls } = await setup();
		const request = new Request("https://docs.example.com/pricing", {
			headers: { "user-agent": "ChatGPT-User/1.0" },
		});
		expect(await serve(request)).toBeNull();
		expect(urls()).toEqual([RULES_URL]);
	});

	it("returns null when agent pages are off for the site", async () => {
		const { serve, urls } = await setup({
			[RULES_URL]: rulesAnswer(
				siteRules({
					sites: [
						{ hostname: HOST, agentPages: { enabled: false, paths: ["*"] } },
					],
				}),
			),
			[PRICING_URL]: page(),
		});
		expect(await serve()).toBeNull();
		expect(urls()).toEqual([RULES_URL]);
	});

	it("matches the host whatever its case in the rules file", async () => {
		const { serve } = await setup({
			[RULES_URL]: rulesAnswer(
				siteRules({
					sites: [
						{
							hostname: "WWW.Example.COM",
							agentPages: { enabled: true, paths: ["/pricing"] },
						},
					],
				}),
			),
			[PRICING_URL]: page(),
		});
		expect((await serve())?.status).toBe(200);
	});

	it("accepts a pagesUrl with a trailing slash", async () => {
		const { serve } = await setup({
			[RULES_URL]: rulesAnswer(siteRules({ pagesUrl: `${PAGES_URL}/` })),
			[PRICING_URL]: page(),
		});
		expect((await serve())?.status).toBe(200);
	});

	it("gives up on the first load after 300 ms", async () => {
		const { serve } = await setup({ [RULES_URL]: hang, [PRICING_URL]: page() });
		const started = Date.now();
		expect(await serve()).toBeNull();
		const elapsed = Date.now() - started;
		expect(elapsed).toBeGreaterThanOrEqual(250);
		expect(elapsed).toBeLessThan(1500);
	});
});

describe("serveAgentPage: paths", () => {
	async function served(path: string, paths: string[]) {
		const { serve, urls } = await setup({
			[RULES_URL]: rulesAnswer(
				siteRules({
					sites: [{ hostname: HOST, agentPages: { enabled: true, paths } }],
				}),
			),
		});
		await serve(agentPageRequest(path));
		return urls().some((url) => url.startsWith(PAGES_URL));
	}

	it.each([
		["/products", true],
		["/products/", true],
		["/products/shoes", true],
		["/products/shoes/red", true],
		["/productsx", false],
		["/product", false],
		["/", false],
		["/about/products/shoes", false],
	])("folder /products/* and %s gives %s", async (path, expected) => {
		expect(await served(path, ["/products/*"])).toBe(expected);
	});

	it.each([
		["/pricing", true],
		["/pricing/", true],
		["/pricing/team", false],
		["/Pricing", false],
		["/pricin", false],
	])("exact /pricing and %s gives %s", async (path, expected) => {
		expect(await served(path, ["/pricing"])).toBe(expected);
	});

	it.each(["*", "/*"])("%s matches every path", async (pattern) => {
		expect(await served("/", [pattern])).toBe(true);
		expect(await served("/a/b/c", [pattern])).toBe(true);
	});

	it("matches the root only when listed", async () => {
		expect(await served("/", ["/"])).toBe(true);
		expect(await served("/pricing", ["/"])).toBe(false);
	});

	it("returns null when no entry matches", async () => {
		expect(await served("/blog", ["/pricing", "/products/*"])).toBe(false);
	});
});

describe("serveAgentPage: user agents", () => {
	it.each([
		["a browser", "Mozilla/5.0 (Macintosh) Safari/605.1.15", []],
		["a training crawler", "Mozilla/5.0 (compatible; GPTBot/1.2)", [RULES_URL]],
		["no user agent", "", []],
	])("returns null for %s", async (_name, userAgent, fetched) => {
		const { serve, urls } = await setup();
		const request = new Request(`https://${HOST}/pricing`, {
			headers: userAgent ? { "user-agent": userAgent } : {},
		});
		expect(await serve(request)).toBeNull();
		expect(urls()).toEqual(fetched);
	});

	it("matches a token whatever the case of the user agent", async () => {
		const { serve } = await setup();
		const request = new Request(`https://${HOST}/pricing`, {
			headers: { "user-agent": "CLAUDE-USER/1.0" },
		});
		expect((await serve(request))?.status).toBe(200);
	});

	it.each<[string, unknown]>([
		["missing", undefined],
		["empty", []],
		["an empty token", [""]],
		["a string", "claude"],
		["null", null],
		["a number among strings", ["a", 1]],
		["a list without the agent's token", ["someone-else"]],
	])(
		"serves ChatGPT-User whatever the site rules hold in userAgentTokens: %s",
		async (_name, userAgentTokens) => {
			const { serve, urls } = await setup({
				[RULES_URL]: rulesAnswer(siteRules({ userAgentTokens })),
				[PRICING_URL]: page(),
			});
			expect((await serve())?.status).toBe(200);
			expect(urls()).toEqual([RULES_URL, PRICING_URL]);
		},
	);

	it("never serves a browser HTML because userAgentTokens names a token of its user agent", async () => {
		const { serve, urls } = await setup({
			[RULES_URL]: rulesAnswer(
				siteRules({ userAgentTokens: ["mozilla", "chrome", "safari"] }),
			),
			[PRICING_URL]: page(),
		});
		const request = new Request(`https://${HOST}/pricing`, {
			headers: {
				"user-agent":
					"Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36",
				accept: "text/html,*/*;q=0.8",
			},
		});
		expect(await serve(request)).toBeNull();
		expect(urls()).toEqual([]);
	});
});

const AGENT_RULES_URL = `${API_URL}/api/v2/agent-traffic/rules`;
const CHROME =
	"Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36";
const CLAUDEBOT =
	"Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ClaudeBot/1.0; +claudebot@anthropic.com)";
const CLAUDE_USER = "Claude-User/1.0 (+https://anthropic.com)";
const GPTBOT = "Mozilla/5.0 (compatible; GPTBot/1.2)";
const CHATGPT_USER_IP = "4.151.71.177";
const GPTBOT_IP = "4.227.36.5";

const echoFormat: Handler = (_url, init) => {
	const accept = new Headers(init?.headers).get("accept");
	return accept === "text/html"
		? new Response("<h1>Pricing</h1>", {
				headers: { "content-type": "text/html; charset=utf-8" },
			})
		: new Response("# Pricing", {
				headers: { "content-type": "text/markdown; charset=utf-8" },
			});
};

async function servedFormat(
	headers: Record<string, string>,
	path = "/pricing",
) {
	const { serve, calls } = await setup({
		[RULES_URL]: rulesAnswer(
			siteRules({
				sites: [
					{
						hostname: HOST,
						agentPages: {
							enabled: true,
							paths: ["/pricing", "/.well-known/search"],
						},
					},
				],
			}),
		),
		[PRICING_URL]: echoFormat,
		[`${PAGES_URL}/${HOST}/.well-known/search?q=price`]: echoFormat,
	});
	const response = await serve(
		new Request(`https://${HOST}${path}`, { headers }),
	);
	const pageCalls = calls.filter((call) => call.url.startsWith(PAGES_URL));
	const asked = pageCalls.map((call) =>
		new Headers(call.init?.headers).get("accept"),
	);
	return {
		status: response?.status ?? null,
		asked,
		contentType: response?.headers.get("content-type") ?? null,
	};
}

describe("serveAgentPage: the detection of isAgent decides", () => {
	it.each<[string, Record<string, string>, string | null]>([
		[
			"a browser that signs with signature-agent",
			{ "user-agent": CHROME, "signature-agent": '"https://chatgpt.com"' },
			"text/html",
		],
		[
			"a browser with a dpop header",
			{ "user-agent": CHROME, dpop: "x" },
			"text/html",
		],
		[
			"a browser with the DPoP authorization scheme",
			{ "user-agent": CHROME, authorization: "DPoP eyJhbGciOi" },
			"text/html",
		],
		[
			"a browser from a ChatGPT-User range",
			{ "user-agent": CHROME, "x-forwarded-for": CHATGPT_USER_IP },
			"text/html",
		],
		[
			"a browser from a ChatGPT-User range that asks for Markdown at q 0.1",
			{
				"user-agent": CHROME,
				"x-forwarded-for": CHATGPT_USER_IP,
				accept: "text/html, text/markdown;q=0.1",
			},
			"text/markdown",
		],
		["Claude-User with no accept", { "user-agent": CLAUDE_USER }, "text/html"],
		[
			"Claude-User from a GPTBot range",
			{ "user-agent": CLAUDE_USER, "x-forwarded-for": GPTBOT_IP },
			"text/html",
		],
		[
			"Diffbot-User, whose token holds the crawler token diffbot",
			{ "user-agent": "Mozilla/5.0 (compatible; Diffbot-User/1.0)" },
			"text/html",
		],
		[
			"a signed browser from a ChatGPT-User range",
			{
				"user-agent": CHROME,
				"x-forwarded-for": CHATGPT_USER_IP,
				"signature-agent": '"https://chatgpt.com"',
			},
			"text/html",
		],
		[
			"Claude-User that names Markdown below HTML",
			{ "user-agent": CLAUDE_USER, accept: "text/markdown;q=0.5, text/html" },
			"text/markdown",
		],
		[
			"Claude-User that names Markdown at q 0.001",
			{ "user-agent": CLAUDE_USER, accept: "text/html, text/markdown;q=0.001" },
			"text/markdown",
		],
		[
			"Claude-User that names Markdown at q 0",
			{ "user-agent": CLAUDE_USER, accept: "text/markdown;q=0, text/html" },
			"text/html",
		],
		[
			"a crawler that prefers Markdown",
			{ "user-agent": CLAUDEBOT, accept: "text/markdown, text/html;q=0.5" },
			"text/markdown",
		],
		[
			"a crawler that prefers Markdown at equal q",
			{ "user-agent": CLAUDEBOT, accept: "text/html, text/markdown" },
			"text/markdown",
		],
	])("%s gets the page as %s", async (_name, headers, expected) => {
		const result = await servedFormat(headers);
		expect(result.asked).toEqual([expected]);
		expect(result.status).toBe(200);
	});

	it.each<[string, Record<string, string>]>([
		["a crawler with no accept", { "user-agent": CLAUDEBOT }],
		[
			"a crawler that asks for HTML",
			{ "user-agent": CLAUDEBOT, accept: "text/html,*/*;q=0.8" },
		],
		[
			"a crawler that names Markdown below HTML",
			{ "user-agent": CLAUDEBOT, accept: "text/markdown;q=0.5, text/html" },
		],
		[
			"a crawler that signs its request",
			{ "user-agent": CLAUDEBOT, "signature-agent": '"https://claude.ai"' },
		],
		[
			"a browser from a GPTBot range",
			{ "user-agent": CHROME, "x-forwarded-for": GPTBOT_IP },
		],
		[
			"a browser that names Markdown below HTML",
			{ "user-agent": CHROME, accept: "text/markdown;q=0.5, text/html" },
		],
		[
			"GPTBot from a ChatGPT-User range",
			{ "user-agent": GPTBOT, "x-forwarded-for": CHATGPT_USER_IP },
		],
		[
			"a signed browser from a GPTBot range",
			{
				"user-agent": CHROME,
				"x-forwarded-for": GPTBOT_IP,
				"signature-agent": '"https://chatgpt.com"',
			},
		],
	])("%s gets the site", async (_name, headers) => {
		const result = await servedFormat(headers);
		expect(result).toEqual({ status: null, asked: [], contentType: null });
	});

	it("a crawler that asks for HTML on /.well-known/search gets Markdown", async () => {
		const result = await servedFormat(
			{ "user-agent": CLAUDEBOT, accept: "text/html" },
			"/.well-known/search?q=price",
		);
		expect(result.asked).toEqual(["text/markdown"]);
		expect(result.status).toBe(200);
	});
});

describe("serveAgentPage: after isAgent loads remote rules", () => {
	async function afterSwap() {
		const relay = await freshRelay();
		stubFetch({
			[AGENT_RULES_URL]: () =>
				Response.json({
					success: true,
					message: "success",
					data: {
						version: 1,
						tokens: ["zqagent", "gptbot", "zqcrawler"],
						crawlerTokens: ["zqcrawler"],
						ipRanges: [{ ipv4: ["198.18.0.0/16"], ipv6: [], crawler: true }],
					},
				}),
			[RULES_URL]: rulesAnswer(),
			[PRICING_URL]: echoFormat,
		});
		const pending: Promise<unknown>[] = [];
		relay.isAgent(new Request(`https://${HOST}/`), {
			apiUrl: API_URL,
			waitUntil: (promise) => {
				pending.push(promise);
			},
		});
		await Promise.all(pending);
		const both = async (headers: Record<string, string>) => {
			const request = () => new Request(`https://${HOST}/pricing`, { headers });
			const agent = relay.isAgent(request(), { apiUrl: API_URL });
			const response = await relay.serveAgentPage(request(), {
				key: KEY,
				apiUrl: API_URL,
			});
			return {
				agent,
				contentType: response?.headers.get("content-type") ?? null,
			};
		};
		return { both };
	}

	it("serves HTML to a token only the remote list knows", async () => {
		const { both } = await afterSwap();
		expect(await both({ "user-agent": "zqagent/1.0" })).toEqual({
			agent: true,
			contentType: "text/html; charset=utf-8",
		});
	});

	it("serves HTML to GPTBot when the remote list keeps it off the crawler list", async () => {
		const { both } = await afterSwap();
		expect(await both({ "user-agent": GPTBOT })).toEqual({
			agent: true,
			contentType: "text/html; charset=utf-8",
		});
	});

	it("gives the site to a remote crawler token and to a remote crawler range", async () => {
		const { both } = await afterSwap();
		expect(await both({ "user-agent": "zqcrawler/1.0" })).toEqual({
			agent: true,
			contentType: null,
		});
		expect(
			await both({ "user-agent": CHROME, "x-forwarded-for": "198.18.3.3" }),
		).toEqual({ agent: true, contentType: null });
	});

	it("gives the site to Claude-User once the remote list drops its token", async () => {
		const { both } = await afterSwap();
		expect(await both({ "user-agent": CLAUDE_USER })).toEqual({
			agent: false,
			contentType: null,
		});
	});
});

describe("serveAgentPage: the stored page", () => {
	it.each([
		["a 404", () => new Response("missing", { status: 404 })],
		[
			"a 201",
			() =>
				new Response("x", {
					status: 201,
					headers: { "content-type": "text/markdown" },
				}),
		],
		["JSON", page('{"a":1}', "application/json")],
		["no content type", () => new Response(new Uint8Array([1, 2]))],
		["a network failure", () => Promise.reject(new TypeError("fetch failed"))],
	])("returns null for %s", async (_name, handler) => {
		const { serve } = await setup({
			[RULES_URL]: rulesAnswer(),
			[PRICING_URL]: handler,
		});
		expect(await serve()).toBeNull();
	});

	it("accepts text/html", async () => {
		const { serve } = await setup({
			[RULES_URL]: rulesAnswer(),
			[PRICING_URL]: page("<h1>x</h1>", "text/html"),
		});
		const response = await serve();
		expect(response?.headers.get("content-type")).toBe("text/html");
	});

	it("aborts and returns null when the headers miss their deadline", async () => {
		let aborted = false;
		const { serve } = await setup({
			[RULES_URL]: rulesAnswer(),
			[PRICING_URL]: (url, init) => {
				init?.signal?.addEventListener("abort", () => {
					aborted = true;
				});
				return hang(url, init);
			},
		});
		const started = Date.now();
		expect(await serve()).toBeNull();
		expect(Date.now() - started).toBeLessThan(1000);
		expect(aborted).toBe(true);
	});

	it("returns null when the fetch ignores the abort signal", async () => {
		const { serve } = await setup({
			[RULES_URL]: rulesAnswer(),
			[PRICING_URL]: () => new Promise<Response>(() => {}),
		});
		expect(await serve()).toBeNull();
	});

	it("returns null when the body misses its deadline", async () => {
		const { serve } = await setup({
			[RULES_URL]: rulesAnswer(),
			[PRICING_URL]: () =>
				new Response(streamOf(["# Pri"], false), {
					headers: { "content-type": "text/markdown" },
				}),
		});
		const started = Date.now();
		expect(await serve()).toBeNull();
		expect(Date.now() - started).toBeLessThan(1000);
	});

	it("returns null past the cap even when Content-Length claims less", async () => {
		const { serve } = await setup({
			[RULES_URL]: rulesAnswer(),
			[PRICING_URL]: () =>
				new Response(streamOf(["0123456789", "0123456"]), {
					headers: { "content-type": "text/markdown", "content-length": "5" },
				}),
		});
		expect(await serve()).toBeNull();
	});

	it("joins a body that arrives in chunks", async () => {
		const { serve } = await setup({
			[RULES_URL]: rulesAnswer(),
			[PRICING_URL]: () =>
				new Response(streamOf(["# Pri", "cing"]), {
					headers: { "content-type": "text/markdown" },
				}),
		});
		expect(await (await serve())?.text()).toBe("# Pricing");
	});

	it("returns null on HEAD when the stored page is missing", async () => {
		const { serve } = await setup({
			[RULES_URL]: rulesAnswer(),
			[PRICING_URL]: () => new Response(null, { status: 404 }),
		});
		expect(
			await serve(agentPageRequest("/pricing", { method: "HEAD" })),
		).toBeNull();
	});
});

describe("serveAgentPage: the rules cache", () => {
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(T0);
	});

	const rulesCalls = (urls: string[]) =>
		urls.filter((url) => url === RULES_URL).length;

	it("loads the rules once while they are fresh", async () => {
		const { serve, urls } = await setup();
		await serve();
		vi.setSystemTime(T0 + 59_999);
		await serve();
		await settle();
		expect(rulesCalls(urls())).toBe(1);
	});

	it("serves stale rules at once and refreshes them in the background", async () => {
		let answer = siteRules();
		let release: () => void = () => {};
		const { serve, urls } = await setup({
			[RULES_URL]: async () => {
				const data = answer;
				if (rulesCalls(urls()) > 1) {
					await new Promise<void>((resolve) => {
						release = resolve;
					});
				}
				return Response.json({ success: true, message: "success", data });
			},
			[PRICING_URL]: page(),
		});
		expect((await serve())?.status).toBe(200);

		answer = siteRules({ sites: [] });
		vi.setSystemTime(T0 + 60_000);
		expect((await serve())?.status).toBe(200);
		expect((await serve())?.status).toBe(200);
		expect((await serve())?.status).toBe(200);
		expect(rulesCalls(urls())).toBe(2);

		release();
		await settle();
		expect(await serve()).toBeNull();
		expect(rulesCalls(urls())).toBe(2);
	});

	it("keeps stale rules when the refresh fails and retries after 5 s", async () => {
		let fail = false;
		const { serve, urls } = await setup({
			[RULES_URL]: () =>
				fail
					? new Response(null, { status: 503 })
					: Response.json({ success: true, data: siteRules() }),
			[PRICING_URL]: page(),
		});
		await serve();
		fail = true;
		vi.setSystemTime(T0 + 60_000);
		expect((await serve())?.status).toBe(200);
		await settle();
		expect(rulesCalls(urls())).toBe(2);

		vi.setSystemTime(T0 + 64_999);
		expect((await serve())?.status).toBe(200);
		await settle();
		expect(rulesCalls(urls())).toBe(2);

		vi.setSystemTime(T0 + 65_000);
		expect((await serve())?.status).toBe(200);
		await settle();
		expect(rulesCalls(urls())).toBe(3);
	});

	it("shares one first load between concurrent requests", async () => {
		let release: () => void = () => {};
		const { serve, urls } = await setup({
			[RULES_URL]: async () => {
				await new Promise<void>((resolve) => {
					release = resolve;
				});
				return Response.json({ success: true, data: siteRules() });
			},
			[PRICING_URL]: page(),
		});
		const pending = [serve(), serve(), serve()];
		await settle();
		release();
		const responses = await Promise.all(pending);
		expect(responses.map((response) => response?.status)).toEqual([
			200, 200, 200,
		]);
		expect(rulesCalls(urls())).toBe(1);
	});

	it("caches nothing on a failed first load and retries no sooner than 5 s", async () => {
		let fail = true;
		const { serve, urls } = await setup({
			[RULES_URL]: () =>
				fail
					? new Response(null, { status: 500 })
					: Response.json({ success: true, data: siteRules() }),
			[PRICING_URL]: page(),
		});
		expect(await serve()).toBeNull();
		fail = false;
		vi.setSystemTime(T0 + 4_999);
		expect(await serve()).toBeNull();
		expect(rulesCalls(urls())).toBe(1);

		vi.setSystemTime(T0 + 5_000);
		expect((await serve())?.status).toBe(200);
		expect(rulesCalls(urls())).toBe(2);
	});

	it("keeps a separate cache per API URL and token", async () => {
		const otherKey = "wwt_other.b3JnLWtleS1zZWNyZXQ";
		const otherRules = `${API_URL}/api/v2/agent-traffic/serve/other/rules`;
		const { serve, urls } = await setup({
			[RULES_URL]: rulesAnswer(),
			[otherRules]: rulesAnswer(siteRules({ sites: [] })),
			[PRICING_URL]: page(),
		});
		expect((await serve())?.status).toBe(200);
		expect(await serve(agentPageRequest(), { key: otherKey })).toBeNull();
		expect(urls().filter((url) => url === otherRules)).toHaveLength(1);
	});

	it("hands the background refresh to the Vercel waitUntil", async () => {
		const waited: Promise<unknown>[] = [];
		Reflect.set(globalThis, REQUEST_CONTEXT, {
			get: () => ({
				waitUntil: (promise: Promise<unknown>) => waited.push(promise),
			}),
		});
		const { serve } = await setup();
		await serve();
		expect(waited).toHaveLength(0);
		vi.setSystemTime(T0 + 60_000);
		await serve();
		expect(waited).toHaveLength(1);
		await Promise.all(waited);
	});
});

describe("serveAgentPage: never throws", () => {
	it("returns null when reading the request throws", async () => {
		const { relay } = await setup();
		const request = agentPageRequest();
		Object.defineProperty(request, "headers", {
			get() {
				throw new Error("boom");
			},
		});
		await expect(
			relay.serveAgentPage(request, { key: KEY, apiUrl: API_URL }),
		).resolves.toBeNull();
	});
});

describe("serveAgentPage: the page URL it fetches", () => {
	const HOME_PAGE_URL =
		"https://relay.test/api/v2/agent-traffic/serve/tok-EN_123/pages/www.example.com";
	const HARDCODED_PRICING_URL =
		"https://relay.test/api/v2/agent-traffic/serve/tok-EN_123/pages/www.example.com/pricing";
	const redirect: Handler = () =>
		new Response(null, {
			status: 308,
			headers: { location: HOME_PAGE_URL },
		});

	const setupWithHome = () =>
		setup({
			[RULES_URL]: rulesAnswer(
				siteRules({
					sites: [
						{
							hostname: HOST,
							agentPages: { enabled: true, paths: ["/", "/pricing"] },
						},
					],
				}),
			),
			[HOME_PAGE_URL]: page("# Home"),
			[`${HOME_PAGE_URL}/`]: redirect,
			[HARDCODED_PRICING_URL]: page(),
			[`${HARDCODED_PRICING_URL}/`]: redirect,
		});

	const pageUrls = (urls: string[]) => urls.filter((url) => url !== RULES_URL);

	it.each(["/", "//", "///"])(
		"fetches the home page without a trailing slash for %s",
		async (path) => {
			const { serve, urls } = await setupWithHome();
			const response = await serve(agentPageRequest(path));
			expect(response?.status).toBe(200);
			expect(await response?.text()).toBe("# Home");
			expect(pageUrls(urls())).toEqual([HOME_PAGE_URL]);
		},
	);

	it("fetches the home page without a trailing slash for a bare origin", async () => {
		const { serve, urls } = await setupWithHome();
		const response = await serve(
			new Request(`https://${HOST}`, {
				headers: { "user-agent": "ChatGPT-User/1.0" },
			}),
		);
		expect(response?.status).toBe(200);
		expect(pageUrls(urls())).toEqual([HOME_PAGE_URL]);
	});

	it.each(["/pricing", "/pricing/", "/pricing//"])(
		"fetches the slashless pricing page for %s",
		async (path) => {
			const { serve, urls } = await setupWithHome();
			const response = await serve(agentPageRequest(path));
			expect(await response?.text()).toBe("# Pricing");
			expect(pageUrls(urls())).toEqual([HARDCODED_PRICING_URL]);
		},
	);

	it.each([
		["/?q=1", `${HOME_PAGE_URL}?q=1`],
		["/?", HOME_PAGE_URL],
		["/#top", HOME_PAGE_URL],
		["/pricing?plan=team&x=%2F", `${HARDCODED_PRICING_URL}?plan=team&x=%2F`],
		["/pricing/?plan=team", `${HARDCODED_PRICING_URL}?plan=team`],
	])(
		"puts the query string of %s after the slashless page URL",
		async (path, url) => {
			const { serve, urls } = await setupWithHome();
			await serve(agentPageRequest(path));
			expect(pageUrls(urls())).toEqual([url]);
		},
	);

	it.each(["/", "//", "/pricing/", "/pricing"])(
		"never puts a double slash after the scheme for %s",
		async (path) => {
			const { serve, urls } = await setupWithHome();
			await serve(agentPageRequest(path));
			const fetched = urls();
			expect(fetched.length).toBeGreaterThan(1);
			for (const url of fetched) {
				expect(url.slice("https://".length)).not.toContain("//");
				expect(url.endsWith("/")).toBe(false);
			}
		},
	);
});

describe("pageFormat", () => {
	it.each([
		["text/markdown", "markdown"],
		["text/markdown;q=1", "markdown"],
		["text/markdown;q=0.001", "markdown"],
		["text/markdown; q=0.5", "markdown"],
		["text/markdown ; level=1 ; q=0.8", "markdown"],
		["TEXT/MARKDOWN", "markdown"],
		["Text/Markdown;Q=0.5", "markdown"],
		["  text/markdown  ", "markdown"],
		["text/html, text/markdown", "markdown"],
		["text/html;q=0.9, application/json, text/markdown;q=0.1", "markdown"],
		["text/markdown; charset=utf-8", "markdown"],
		["text/markdown;q=0, text/markdown", "markdown"],
		["text/html", "html"],
		["*/*", "html"],
		["text/*", "html"],
		["", "html"],
		["text/markdown;q=0", "html"],
		["text/markdown;q=0.0", "html"],
		["text/markdown; q=0.000", "html"],
		["TEXT/MARKDOWN;Q=0", "html"],
		["text/html, text/markdown;q=0", "html"],
		["text/markdownx", "html"],
		["application/text/markdown", "html"],
		["text/plain, application/json", "html"],
	])("reads %j as %s", (accept, expected) => {
		expect(pageFormat(accept)).toBe(expected);
	});
});

describe("serveAgentPage: the page format follows the Accept header", () => {
	const acceptSentUpstream = async (accept: string | undefined) => {
		const { serve, calls } = await setup();
		await serve(
			agentPageRequest("/pricing", {
				headers: accept === undefined ? {} : { accept },
			}),
		);
		return new Headers(
			calls.find((call) => call.url === PRICING_URL)?.init?.headers,
		).get("accept");
	};

	it.each([
		["text/markdown", "text/markdown"],
		["text/html, text/markdown;q=0.5", "text/markdown"],
		["text/html", "text/html"],
		["*/*", "text/html"],
		["text/markdown;q=0", "text/html"],
		[undefined, "text/html"],
	])("with Accept %j it fetches with %j", async (accept, upstream) => {
		expect(await acceptSentUpstream(accept)).toBe(upstream);
	});

	it("serves the body the upstream returned for a Markdown agent", async () => {
		const { serve } = await setup({
			[RULES_URL]: rulesAnswer(),
			[PRICING_URL]: page("# Pricing"),
		});
		const response = await serve(
			agentPageRequest("/pricing", { headers: { accept: "text/markdown" } }),
		);
		expect(response?.status).toBe(200);
		expect(response?.headers.get("content-type")).toBe(
			"text/markdown; charset=utf-8",
		);
		expect(await response?.text()).toBe("# Pricing");
	});

	it("serves the body the upstream returned for an HTML agent", async () => {
		const { serve } = await setup({
			[RULES_URL]: rulesAnswer(),
			[PRICING_URL]: page("<h1>Pricing</h1>", "text/html; charset=utf-8"),
		});
		const response = await serve(
			agentPageRequest("/pricing", { headers: { accept: "text/html" } }),
		);
		expect(response?.status).toBe(200);
		expect(response?.headers.get("content-type")).toBe(
			"text/html; charset=utf-8",
		);
		expect(await response?.text()).toBe("<h1>Pricing</h1>");
	});
});
