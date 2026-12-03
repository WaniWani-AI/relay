import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseSiteRules } from "../src/agent-page";
import type { CloudFrontRequest } from "../src/index";
import {
	API_URL,
	freshRelay,
	type Handler,
	INGEST_TOKEN,
	KEY,
	stubFetch,
} from "./helpers";

const RULES_URL = `${API_URL}/api/v2/agent-traffic/serve/${INGEST_TOKEN}/rules`;
const BOT_LIST_URL = `${API_URL}/api/v2/agent-traffic/rules`;
const PAGES_URL = `${API_URL}/api/v2/agent-traffic/serve/${INGEST_TOKEN}/pages`;
const HOST = "www.example.com";
const SITE_URL = `${PAGES_URL}/${HOST}`;
const SEARCH_PATH = "/.well-known/search";
const SEARCH_URL = `${SITE_URL}${SEARCH_PATH}`;
const SEARCH_LOOKALIKES = ["/.well-known/search/x", "/.well-known/searchx"];
const ORIGIN_HOST = "origin-bucket.s3.amazonaws.com";
const PREFIX = "/__waniwani-agent/";
const CAP = 16_384;

const CHATGPT_USER_UA =
	"Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0; +https://openai.com/bot";
const GPTBOT_UA =
	"Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; GPTBot/1.2; +https://openai.com/gptbot";
const CHROME_UA =
	"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";
const BROWSER_ACCEPT =
	"text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";

const SEARCH_ANSWER = "# Search results for: price\n\n## /pricing";
const QUESTION = "What does the team plan cost?";
const JSON_QUESTION = JSON.stringify({ q: QUESTION });

const JSON_FILES = [
	"/.well-known/ai-catalog.json",
	"/openapi.json",
	"/.well-known/mcp.json",
	"/.well-known/mcp/server-card.json",
];

type AgentPages = { enabled: boolean; paths: string[] };

const ALL_PAGES: AgentPages = {
	enabled: true,
	paths: [
		"/",
		"/pricing",
		"/llms.txt",
		SEARCH_PATH,
		...SEARCH_LOOKALIKES,
		...JSON_FILES,
	],
};

function siteRules(
	deadlines: Record<string, unknown> = {},
	agentPages: AgentPages = ALL_PAGES,
) {
	return {
		version: 1,
		pagesUrl: PAGES_URL,
		userAgentTokens: ["chatgpt-user", "claude-user"],
		deadlines: { headersMs: 50, bodyMs: 50, ...deadlines },
		maxBodyBytes: 4096,
		sites: [
			{
				hostname: HOST,
				blockedUserAgentTokens: ["gptbot"],
				agentPages,
			},
		],
	};
}

const rulesWith =
	(deadlines: Record<string, unknown> = {}, agentPages?: AgentPages): Handler =>
	() =>
		Response.json({
			success: true,
			message: "success",
			data: siteRules(deadlines, agentPages),
		});

const answer =
	(
		body: string | null,
		init: { status?: number; headers?: Record<string, string> } = {},
	): Handler =>
	() =>
		new Response(body, {
			status: init.status ?? 200,
			headers: { "content-type": "application/json", ...init.headers },
		});

const delayed =
	(ms: number, handler: Handler): Handler =>
	(url, init) =>
		new Promise((resolve) => setTimeout(() => resolve(handler(url, init)), ms));

const textAnswer = (body: string): Handler =>
	answer(body, {
		headers: { "content-type": "text/plain; charset=utf-8" },
	});

const searchAnswer = (
	init: {
		body?: string | null;
		status?: number;
		headers?: Record<string, string>;
	} = {},
): Handler =>
	answer(init.body === undefined ? SEARCH_ANSWER : init.body, {
		status: init.status,
		headers: {
			"content-type": "text/markdown; charset=utf-8",
			...init.headers,
		},
	});

async function setup(routes: Record<string, Handler>) {
	const relay = await freshRelay();
	const stub = stubFetch({
		[RULES_URL]: rulesWith(),
		[BOT_LIST_URL]: () => new Response(null, { status: 503 }),
		...routes,
	});
	const options = { key: KEY, apiUrl: API_URL };
	const serve = (request: Request) => relay.serveAgentPage(request, options);
	const serveCloudFront = (request: CloudFrontRequest) =>
		relay.serveAgentPage(request, options);
	const view = (request: CloudFrontRequest) =>
		relay.handleViewerRequest(request, options);
	const pageCalls = () =>
		stub.calls.filter((call) => call.url.startsWith(`${PAGES_URL}/`));
	return { ...stub, relay, serve, serveCloudFront, view, pageCalls };
}

type ClientInit = {
	method?: string;
	body?: BodyInit;
	headers?: Record<string, string>;
};

const clientRequest = (path: string, init: ClientInit = {}) =>
	new Request(`https://${HOST}${path}`, {
		method: init.method ?? "GET",
		body: init.body,
		headers: init.headers,
	});

const agentRequest = (path: string, init: ClientInit = {}) =>
	clientRequest(path, {
		...init,
		headers: { "user-agent": CHATGPT_USER_UA, ...init.headers },
	});

const browserRequest = (path: string, init: ClientInit = {}) =>
	clientRequest(path, {
		...init,
		headers: {
			"user-agent": CHROME_UA,
			accept: BROWSER_ACCEPT,
			...init.headers,
		},
	});

function streamedQuery(
	body: ReadableStream<Uint8Array>,
	headers: Record<string, string>,
) {
	const init: RequestInit & { duplex: "half" } = {
		method: "QUERY",
		body,
		headers,
		duplex: "half",
	};
	return new Request(`https://${HOST}${SEARCH_PATH}`, init);
}

const bytesOf = (text: string) => new TextEncoder().encode(text);

const sentHeaders = (call: { init: RequestInit | undefined } | undefined) =>
	new Headers(call?.init?.headers);

const sentBytes = (call: { init: RequestInit | undefined } | undefined) => {
	const body = call?.init?.body;
	return body instanceof Uint8Array ? Array.from(body) : body;
};

const sentText = (call: { init: RequestInit | undefined } | undefined) => {
	const body = call?.init?.body;
	return body instanceof Uint8Array ? new TextDecoder().decode(body) : body;
};

function slowStream(first: Uint8Array, rest: Uint8Array, ms: number) {
	return new ReadableStream<Uint8Array>({
		async start(controller) {
			controller.enqueue(first);
			await new Promise((resolve) => setTimeout(resolve, ms));
			controller.enqueue(rest);
			controller.close();
		},
	});
}

beforeEach(() => {
	vi.stubEnv("WANIWANI_AGENT_TRAFFIC_KEY", "");
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
});

describe("serveAgentPage: the query string", () => {
	it("forwards ?goal= and need on llms.txt", async () => {
		const url = `${SITE_URL}/llms.txt?goal=pricing&need=quote`;
		const { serve, pageCalls } = await setup({ [url]: textAnswer("# Site") });
		const response = await serve(
			agentRequest("/llms.txt?goal=pricing&need=quote"),
		);
		expect(await response?.text()).toBe("# Site");
		expect(pageCalls().map((call) => call.url)).toEqual([url]);
	});

	it("fetches each search query on its own, so one answer never serves another query", async () => {
		const { serve, pageCalls } = await setup({
			[`${SEARCH_URL}?q=a`]: searchAnswer({ body: "# a" }),
			[`${SEARCH_URL}?q=b`]: searchAnswer({ body: "# b" }),
		});
		expect(
			await (await serve(agentRequest(`${SEARCH_PATH}?q=a`)))?.text(),
		).toBe("# a");
		expect(
			await (await serve(agentRequest(`${SEARCH_PATH}?q=b`)))?.text(),
		).toBe("# b");
		expect(pageCalls().map((call) => call.url)).toEqual([
			`${SEARCH_URL}?q=a`,
			`${SEARCH_URL}?q=b`,
		]);
	});
});

describe("serveAgentPage: the agent header", () => {
	it("sends the user agent as it came in x-waniwani-agent", async () => {
		const { serve, pageCalls } = await setup({
			[`${SITE_URL}/pricing`]: textAnswer("# Pricing"),
		});
		await serve(agentRequest("/pricing"));
		expect(sentHeaders(pageCalls()[0]).get("x-waniwani-agent")).toBe(
			CHATGPT_USER_UA,
		);
	});

	it("sends no x-waniwani-agent when the client sends no user agent", async () => {
		const { serve, pageCalls } = await setup({
			[`${SITE_URL}/pricing`]: textAnswer("# Pricing"),
		});
		const response = await serve(
			clientRequest("/pricing", { headers: { accept: "text/markdown" } }),
		);
		expect(response?.status).toBe(200);
		expect(sentHeaders(pageCalls()[0]).has("x-waniwani-agent")).toBe(false);
	});
});

describe("serveAgentPage: QUERY /.well-known/search", () => {
	it("forwards a text/plain question as a QUERY with the same bytes and content type", async () => {
		const { serve, pageCalls } = await setup({ [SEARCH_URL]: searchAnswer() });
		const request = agentRequest(SEARCH_PATH, {
			method: "QUERY",
			body: bytesOf(QUESTION),
			headers: { "content-type": "text/plain" },
		});
		const response = await serve(request);
		expect(response?.status).toBe(200);
		expect(response?.headers.get("content-type")).toBe(
			"text/markdown; charset=utf-8",
		);
		expect(response?.headers.get("x-waniwani-agent-page")).toBe("hit");
		expect(response?.headers.get("cache-control")).toBe("private, no-store");
		expect(response?.headers.get("vary")).toBe("user-agent, accept");
		expect(await response?.text()).toBe(SEARCH_ANSWER);
		const calls = pageCalls();
		expect(calls.map((call) => call.url)).toEqual([SEARCH_URL]);
		expect(calls[0]?.init?.method).toBe("QUERY");
		expect(sentText(calls[0])).toBe(QUESTION);
		const headers = sentHeaders(calls[0]);
		expect(headers.get("content-type")).toBe("text/plain");
		expect(headers.get("accept")).toBe("text/markdown");
		expect(headers.get("x-waniwani-agent")).toBe(CHATGPT_USER_UA);
		expect(headers.get("x-waniwani-relay")).toMatch(/^\d+\.\d+\.\d+/);
		expect(await request.text()).toBe(QUESTION);
	});

	it("forwards a JSON question with application/json", async () => {
		const { serve, pageCalls } = await setup({ [SEARCH_URL]: searchAnswer() });
		const response = await serve(
			agentRequest(SEARCH_PATH, {
				method: "QUERY",
				body: bytesOf(JSON_QUESTION),
				headers: { "content-type": "application/json" },
			}),
		);
		expect(response?.status).toBe(200);
		const call = pageCalls()[0];
		expect(call?.init?.method).toBe("QUERY");
		expect(sentText(call)).toBe(JSON_QUESTION);
		expect(sentHeaders(call).get("content-type")).toBe("application/json");
	});

	it.each([
		"text/plain; charset=utf-8",
		"Text/Plain;Charset=UTF-8",
		"application/json; charset=utf-8",
	])("forwards the content type %s as the client sent it", async (type) => {
		const { serve, pageCalls } = await setup({ [SEARCH_URL]: searchAnswer() });
		const response = await serve(
			agentRequest(SEARCH_PATH, {
				method: "QUERY",
				body: bytesOf(QUESTION),
				headers: { "content-type": type },
			}),
		);
		expect(response?.status).toBe(200);
		expect(sentHeaders(pageCalls()[0]).get("content-type")).toBe(type);
	});

	it("forwards bytes that are not UTF-8 unchanged", async () => {
		const latin1 = [0x70, 0x72, 0x69, 0x78, 0x20, 0xe9, 0xff];
		const { serve, pageCalls } = await setup({ [SEARCH_URL]: searchAnswer() });
		const response = await serve(
			agentRequest(SEARCH_PATH, {
				method: "QUERY",
				body: new Uint8Array(latin1),
				headers: { "content-type": "text/plain; charset=iso-8859-1" },
			}),
		);
		expect(response?.status).toBe(200);
		expect(sentBytes(pageCalls()[0])).toEqual(latin1);
	});

	it.each([
		["no content-type header", {}],
		["an empty content-type header", { "content-type": "" }],
	])("sends text/plain when the client sends %s", async (_label, headers) => {
		const { serve, pageCalls } = await setup({ [SEARCH_URL]: searchAnswer() });
		const request = agentRequest(SEARCH_PATH, {
			method: "QUERY",
			body: bytesOf(QUESTION),
			headers,
		});
		expect(request.headers.get("content-type") ?? "").toBe("");
		const response = await serve(request);
		expect(response?.status).toBe(200);
		expect(sentHeaders(pageCalls()[0]).get("content-type")).toBe("text/plain");
		expect(sentText(pageCalls()[0])).toBe(QUESTION);
	});

	it("keeps the query string of a QUERY", async () => {
		const url = `${SEARCH_URL}?lang=fr&limit=3`;
		const { serve, pageCalls } = await setup({ [url]: searchAnswer() });
		const response = await serve(
			agentRequest(`${SEARCH_PATH}?lang=fr&limit=3`, {
				method: "QUERY",
				body: bytesOf(QUESTION),
			}),
		);
		expect(response?.status).toBe(200);
		expect(pageCalls().map((call) => call.url)).toEqual([url]);
	});

	it("accepts a lowercase query method and forwards it as QUERY", async () => {
		const { serve, pageCalls } = await setup({ [SEARCH_URL]: searchAnswer() });
		const request = agentRequest(SEARCH_PATH, {
			method: "query",
			body: bytesOf(QUESTION),
		});
		expect(request.method).toBe("query");
		expect((await serve(request))?.status).toBe(200);
		expect(pageCalls()[0]?.init?.method).toBe("QUERY");
	});

	it.each<[string, Record<string, string>, string | null]>([
		[
			"a browser",
			{ "user-agent": CHROME_UA, accept: BROWSER_ACCEPT },
			CHROME_UA,
		],
		["a client with no accept", { "user-agent": "curl/8.7.1" }, "curl/8.7.1"],
		["a client with no user agent and no accept", {}, null],
	])("answers a QUERY from %s", async (_label, headers, agent) => {
		const { serve, pageCalls } = await setup({ [SEARCH_URL]: searchAnswer() });
		const response = await serve(
			clientRequest(SEARCH_PATH, {
				method: "QUERY",
				body: bytesOf(QUESTION),
				headers: { "content-type": "text/plain", ...headers },
			}),
		);
		expect(response?.status).toBe(200);
		expect(await response?.text()).toBe(SEARCH_ANSWER);
		const call = pageCalls()[0];
		expect(call?.init?.method).toBe("QUERY");
		expect(sentText(call)).toBe(QUESTION);
		expect(sentHeaders(call).get("accept")).toBe("text/markdown");
		expect(sentHeaders(call).get("x-waniwani-agent")).toBe(agent);
	});

	it.each(["/.well-known/search/", "/.well-known/search//"])(
		"forwards a QUERY on %s to the search path without the slash",
		async (path) => {
			const { serve, pageCalls } = await setup({
				[SEARCH_URL]: searchAnswer(),
			});
			const response = await serve(
				browserRequest(path, { method: "QUERY", body: bytesOf(QUESTION) }),
			);
			expect(response?.status).toBe(200);
			expect(pageCalls().map((call) => call.url)).toEqual([SEARCH_URL]);
			expect(pageCalls()[0]?.init?.method).toBe("QUERY");
		},
	);

	it("forwards a body of exactly the cap", async () => {
		const { relay, serve, pageCalls } = await setup({
			[SEARCH_URL]: searchAnswer(),
		});
		expect(relay.settings.searchMaxBodyBytes).toBe(CAP);
		const body = "q".repeat(CAP);
		const response = await serve(
			agentRequest(SEARCH_PATH, { method: "QUERY", body: bytesOf(body) }),
		);
		expect(response?.status).toBe(200);
		expect(sentText(pageCalls()[0])).toBe(body);
	});

	it("gives a body one byte over the cap to the site, which can still read it", async () => {
		const { serve, pageCalls, calls } = await setup({
			[SEARCH_URL]: searchAnswer(),
		});
		const body = "q".repeat(CAP + 1);
		const request = agentRequest(SEARCH_PATH, {
			method: "QUERY",
			body: bytesOf(body),
		});
		expect(await serve(request)).toBeNull();
		expect(pageCalls()).toEqual([]);
		expect(calls.map((call) => call.url)).toContain(RULES_URL);
		expect(await request.text()).toBe(body);
	});

	it("gives a streamed body over the cap with no content-length to the site, which can still read all of it", async () => {
		const { serve, pageCalls } = await setup({ [SEARCH_URL]: searchAnswer() });
		const half = new Uint8Array(CAP / 2 + 1).fill(0x71);
		const request = streamedQuery(
			new ReadableStream<Uint8Array>({
				start(controller) {
					controller.enqueue(half);
					controller.enqueue(half);
					controller.close();
				},
			}),
			{ "user-agent": CHROME_UA },
		);
		expect(request.headers.has("content-length")).toBe(false);
		expect(await serve(request)).toBeNull();
		expect(pageCalls()).toEqual([]);
		expect((await request.arrayBuffer()).byteLength).toBe(half.length * 2);
	});

	it("gives a body whose content-length is over the cap to the site without forwarding it", async () => {
		const { serve, pageCalls } = await setup({ [SEARCH_URL]: searchAnswer() });
		const request = agentRequest(SEARCH_PATH, {
			method: "QUERY",
			body: bytesOf(QUESTION),
			headers: { "content-length": String(CAP + 1) },
		});
		expect(await serve(request)).toBeNull();
		expect(pageCalls()).toEqual([]);
		expect(await request.text()).toBe(QUESTION);
	});

	it.each([
		["no body", undefined],
		["an empty body", new Uint8Array(0)],
	])("gives a QUERY with %s to the site", async (_label, body) => {
		const { serve, pageCalls } = await setup({ [SEARCH_URL]: searchAnswer() });
		expect(
			await serve(agentRequest(SEARCH_PATH, { method: "QUERY", body })),
		).toBeNull();
		expect(pageCalls()).toEqual([]);
	});

	it("gives a body slower than bodyMs to the site, which can still read all of it", async () => {
		const { serve, pageCalls } = await setup({ [SEARCH_URL]: searchAnswer() });
		const request = streamedQuery(
			slowStream(bytesOf("What does "), bytesOf("it cost?"), 200),
			{ "user-agent": CHATGPT_USER_UA, "content-type": "text/plain" },
		);
		const started = Date.now();
		expect(await serve(request)).toBeNull();
		expect(Date.now() - started).toBeLessThan(180);
		expect(pageCalls()).toEqual([]);
		expect(await request.text()).toBe("What does it cost?");
	});

	it("forwards a streamed body that arrives within bodyMs", async () => {
		const { serve, pageCalls } = await setup({
			[RULES_URL]: rulesWith({ bodyMs: 400 }),
			[SEARCH_URL]: searchAnswer(),
		});
		const request = streamedQuery(
			slowStream(bytesOf("What does "), bytesOf("it cost?"), 60),
			{ "user-agent": CHATGPT_USER_UA },
		);
		expect((await serve(request))?.status).toBe(200);
		expect(sentText(pageCalls()[0])).toBe("What does it cost?");
	});

	it("answers a blocked agent's QUERY with 403 and forwards nothing", async () => {
		const { serve, pageCalls } = await setup({ [SEARCH_URL]: searchAnswer() });
		const response = await serve(
			agentRequest(SEARCH_PATH, {
				method: "QUERY",
				body: bytesOf(QUESTION),
				headers: { "user-agent": GPTBOT_UA },
			}),
		);
		expect(response?.status).toBe(403);
		expect(response?.headers.get("x-waniwani-blocked")).toBe("1");
		expect(response?.headers.get("content-type")).toBe(
			"text/plain; charset=utf-8",
		);
		expect(await response?.text()).toBe("Forbidden");
		expect(pageCalls()).toEqual([]);
	});

	it("answers a blocked agent's QUERY with 403 even when the body is over the cap", async () => {
		const { serve, pageCalls } = await setup({ [SEARCH_URL]: searchAnswer() });
		const response = await serve(
			agentRequest(SEARCH_PATH, {
				method: "QUERY",
				body: bytesOf("q".repeat(CAP + 1)),
				headers: { "user-agent": GPTBOT_UA },
			}),
		);
		expect(response?.status).toBe(403);
		expect(pageCalls()).toEqual([]);
	});

	it("gives a QUERY with x-waniwani-render to the site", async () => {
		const { serve, pageCalls } = await setup({ [SEARCH_URL]: searchAnswer() });
		const request = browserRequest(SEARCH_PATH, {
			method: "QUERY",
			body: bytesOf(QUESTION),
			headers: { "x-waniwani-render": "1" },
		});
		expect(await serve(request)).toBeNull();
		expect(pageCalls()).toEqual([]);
		expect(await request.text()).toBe(QUESTION);
	});

	it.each<[string, AgentPages]>([
		["agent pages are off", { enabled: false, paths: ["*"] }],
		[
			"the site does not list the search path",
			{ enabled: true, paths: ["/pricing"] },
		],
	])("gives a QUERY to the site when %s", async (_label, agentPages) => {
		const { serve, pageCalls } = await setup({
			[RULES_URL]: rulesWith({}, agentPages),
			[SEARCH_URL]: searchAnswer(),
		});
		const request = browserRequest(SEARCH_PATH, {
			method: "QUERY",
			body: bytesOf(QUESTION),
		});
		expect(await serve(request)).toBeNull();
		expect(pageCalls()).toEqual([]);
		expect(await request.text()).toBe(QUESTION);
	});

	it("gives a QUERY to the site when the host has no site", async () => {
		const { serve, pageCalls } = await setup({});
		const request = new Request(`https://other.example.com${SEARCH_PATH}`, {
			method: "QUERY",
			body: bytesOf(QUESTION),
			headers: { "user-agent": CHATGPT_USER_UA },
		});
		expect(await serve(request)).toBeNull();
		expect(pageCalls()).toEqual([]);
	});

	it.each(["/pricing", "/", "/llms.txt", ...SEARCH_LOOKALIKES])(
		"gives an agent's QUERY %s to the site without reading the rules",
		async (path) => {
			const { serve, calls } = await setup({
				[`${SITE_URL}${path}`]: textAnswer("# Page"),
			});
			const request = agentRequest(path, {
				method: "QUERY",
				body: bytesOf(QUESTION),
				headers: { accept: "text/markdown" },
			});
			expect(await serve(request)).toBeNull();
			expect(calls).toEqual([]);
			expect(await request.text()).toBe(QUESTION);
		},
	);

	it.each(["POST", "PUT", "PATCH", "DELETE"])(
		"gives an agent's %s on the search path to the site without reading the rules",
		async (method) => {
			const { serve, calls } = await setup({ [SEARCH_URL]: searchAnswer() });
			const request = agentRequest(SEARCH_PATH, {
				method,
				body: JSON_QUESTION,
				headers: { "content-type": "application/json" },
			});
			expect(await serve(request)).toBeNull();
			expect(calls).toEqual([]);
			expect(await request.text()).toBe(JSON_QUESTION);
		},
	);

	it.each(["/pricing", "/", "/llms.txt"])(
		"gives POST %s to the site with no page fetch",
		async (path) => {
			const { serve, calls } = await setup({
				[`${SITE_URL}${path}`]: textAnswer("# Page"),
			});
			expect(
				await serve(agentRequest(path, { method: "POST", body: "{}" })),
			).toBeNull();
			expect(calls).toEqual([]);
		},
	);

	it("forwards nothing for POST or QUERY /ask, even when the site lists every path", async () => {
		const { serve, calls } = await setup({
			[RULES_URL]: rulesWith({}, { enabled: true, paths: ["*"] }),
			[`${SITE_URL}/ask`]: answer("{}"),
		});
		expect(
			await serve(
				agentRequest("/ask", { method: "POST", body: JSON_QUESTION }),
			),
		).toBeNull();
		expect(
			await serve(
				agentRequest("/ask", { method: "QUERY", body: JSON_QUESTION }),
			),
		).toBeNull();
		expect(calls).toEqual([]);
	});
});

describe("serveAgentPage: GET and HEAD /.well-known/search from any client", () => {
	it("answers a browser's GET with the Markdown search, though it asks for HTML", async () => {
		const url = `${SEARCH_URL}?q=price`;
		const { serve, pageCalls } = await setup({ [url]: searchAnswer() });
		const response = await serve(browserRequest(`${SEARCH_PATH}?q=price`));
		expect(response?.status).toBe(200);
		expect(await response?.text()).toBe(SEARCH_ANSWER);
		const call = pageCalls()[0];
		expect(pageCalls().map((entry) => entry.url)).toEqual([url]);
		expect(call?.init?.method).toBeUndefined();
		expect(call?.init?.body).toBeUndefined();
		expect(sentHeaders(call).get("accept")).toBe("text/markdown");
		expect(sentHeaders(call).has("content-type")).toBe(false);
		expect(sentHeaders(call).get("x-waniwani-agent")).toBe(CHROME_UA);
	});

	it("asks for Markdown for an agent that asks for HTML", async () => {
		const url = `${SEARCH_URL}?q=price`;
		const { serve, pageCalls } = await setup({ [url]: searchAnswer() });
		const response = await serve(
			agentRequest(`${SEARCH_PATH}?q=price`, {
				headers: { accept: "text/html" },
			}),
		);
		expect(response?.status).toBe(200);
		expect(sentHeaders(pageCalls()[0]).get("accept")).toBe("text/markdown");
	});

	it("answers a GET with no headers at all", async () => {
		const url = `${SEARCH_URL}?q=price`;
		const { serve, pageCalls } = await setup({ [url]: searchAnswer() });
		const response = await serve(clientRequest(`${SEARCH_PATH}?q=price`));
		expect(response?.status).toBe(200);
		expect(sentHeaders(pageCalls()[0]).has("x-waniwani-agent")).toBe(false);
	});

	it("answers a browser's HEAD with a GET to the service and no body", async () => {
		const url = `${SEARCH_URL}?q=price`;
		const { serve, pageCalls } = await setup({ [url]: searchAnswer() });
		const response = await serve(
			browserRequest(`${SEARCH_PATH}?q=price`, { method: "HEAD" }),
		);
		expect(response?.status).toBe(200);
		expect(response?.headers.get("content-type")).toBe(
			"text/markdown; charset=utf-8",
		);
		expect(response?.headers.get("x-waniwani-agent-page")).toBe("hit");
		expect(response?.body).toBeNull();
		expect(pageCalls()[0]?.init?.method).toBeUndefined();
		expect(pageCalls()[0]?.init?.body).toBeUndefined();
	});

	it("answers a browser's GET on the search path with a trailing slash", async () => {
		const url = `${SEARCH_URL}?q=price`;
		const { serve, pageCalls } = await setup({ [url]: searchAnswer() });
		const response = await serve(browserRequest(`${SEARCH_PATH}/?q=price`));
		expect(response?.status).toBe(200);
		expect(pageCalls().map((call) => call.url)).toEqual([url]);
	});

	it.each(SEARCH_LOOKALIKES)(
		"gives a browser's GET %s to the site without reading the rules",
		async (path) => {
			const { serve, calls } = await setup({
				[`${SITE_URL}${path}?q=price`]: searchAnswer(),
			});
			expect(await serve(browserRequest(`${path}?q=price`))).toBeNull();
			expect(calls).toEqual([]);
		},
	);

	it("gives a browser's GET /pricing to the site without reading the rules", async () => {
		const { serve, calls } = await setup({
			[`${SITE_URL}/pricing`]: textAnswer("# Pricing"),
		});
		expect(await serve(browserRequest("/pricing"))).toBeNull();
		expect(calls).toEqual([]);
	});

	it("answers a blocked agent's GET with 403 and a blocked agent's HEAD with no body", async () => {
		const { serve, pageCalls } = await setup({
			[`${SEARCH_URL}?q=price`]: searchAnswer(),
		});
		const get = await serve(
			agentRequest(`${SEARCH_PATH}?q=price`, {
				headers: { "user-agent": GPTBOT_UA },
			}),
		);
		expect(get?.status).toBe(403);
		expect(await get?.text()).toBe("Forbidden");
		const head = await serve(
			agentRequest(`${SEARCH_PATH}?q=price`, {
				method: "HEAD",
				headers: { "user-agent": GPTBOT_UA },
			}),
		);
		expect(head?.status).toBe(403);
		expect(head?.body).toBeNull();
		expect(pageCalls()).toEqual([]);
	});

	it("gives a browser's GET with x-waniwani-render to the site", async () => {
		const { serve, pageCalls } = await setup({
			[`${SEARCH_URL}?q=price`]: searchAnswer(),
		});
		expect(
			await serve(
				browserRequest(`${SEARCH_PATH}?q=price`, {
					headers: { "x-waniwani-render": "1" },
				}),
			),
		).toBeNull();
		expect(pageCalls()).toEqual([]);
	});

	it("falls back to the site when the service answers the search with JSON", async () => {
		const { serve } = await setup({
			[`${SEARCH_URL}?q=price`]: answer('{"results":[]}'),
		});
		expect(await serve(browserRequest(`${SEARCH_PATH}?q=price`))).toBeNull();
	});
});

describe("serveAgentPage: the search deadline", () => {
	it("gives search 3 seconds when the rules have no askMs", () => {
		expect(parseSiteRules(siteRules())?.deadlines).toEqual({
			headersMs: 50,
			bodyMs: 50,
			askMs: 3000,
		});
	});

	it("keeps a positive askMs from the rules", () => {
		expect(parseSiteRules(siteRules({ askMs: 2500 }))?.deadlines.askMs).toBe(
			2500,
		);
	});

	it.each([
		["zero", 0],
		["negative", -1],
		["a string", "2500"],
		["infinite", Number.POSITIVE_INFINITY],
		["null", null],
	])("uses 3 seconds when askMs is %s", (_label, askMs) => {
		expect(parseSiteRules(siteRules({ askMs }))?.deadlines.askMs).toBe(3000);
	});

	it("serves a GET search that answers after headersMs but within askMs", async () => {
		const { serve } = await setup({
			[RULES_URL]: rulesWith({ askMs: 400 }),
			[`${SEARCH_URL}?q=price`]: delayed(150, searchAnswer()),
		});
		const response = await serve(agentRequest(`${SEARCH_PATH}?q=price`));
		expect(response?.status).toBe(200);
		expect(await response?.text()).toBe(SEARCH_ANSWER);
	});

	it("serves a QUERY search that answers after headersMs but within askMs", async () => {
		const { serve, pageCalls } = await setup({
			[RULES_URL]: rulesWith({ askMs: 400 }),
			[SEARCH_URL]: delayed(150, searchAnswer()),
		});
		const response = await serve(
			browserRequest(SEARCH_PATH, {
				method: "QUERY",
				body: bytesOf(QUESTION),
			}),
		);
		expect(response?.status).toBe(200);
		expect(await response?.text()).toBe(SEARCH_ANSWER);
		expect(pageCalls()[0]?.init?.method).toBe("QUERY");
	});

	it("waits past headersMs for a slow GET and QUERY when the rules have no askMs", async () => {
		const { serve } = await setup({
			[`${SEARCH_URL}?q=price`]: delayed(150, searchAnswer()),
			[SEARCH_URL]: delayed(150, searchAnswer()),
		});
		expect((await serve(agentRequest(`${SEARCH_PATH}?q=price`)))?.status).toBe(
			200,
		);
		const query = await serve(
			agentRequest(SEARCH_PATH, { method: "QUERY", body: bytesOf(QUESTION) }),
		);
		expect(query?.status).toBe(200);
	});

	it("falls back to the site and aborts the fetch when a GET search misses askMs", async () => {
		let aborted = false;
		const { serve } = await setup({
			[RULES_URL]: rulesWith({ askMs: 100 }),
			[`${SEARCH_URL}?q=price`]: (url, init) => {
				init?.signal?.addEventListener("abort", () => {
					aborted = true;
				});
				return delayed(400, searchAnswer())(url, init);
			},
		});
		const started = Date.now();
		expect(await serve(agentRequest(`${SEARCH_PATH}?q=price`))).toBeNull();
		expect(Date.now() - started).toBeLessThan(350);
		expect(aborted).toBe(true);
	});

	it("falls back to the site and aborts the fetch when a QUERY misses askMs, and the site can still read the body", async () => {
		let aborted = false;
		const { serve, pageCalls } = await setup({
			[RULES_URL]: rulesWith({ askMs: 100 }),
			[SEARCH_URL]: (url, init) => {
				init?.signal?.addEventListener("abort", () => {
					aborted = true;
				});
				return delayed(400, searchAnswer())(url, init);
			},
		});
		const request = browserRequest(SEARCH_PATH, {
			method: "QUERY",
			body: bytesOf(QUESTION),
		});
		const started = Date.now();
		expect(await serve(request)).toBeNull();
		expect(Date.now() - started).toBeLessThan(350);
		expect(aborted).toBe(true);
		expect(pageCalls()[0]?.init?.method).toBe("QUERY");
		expect(await request.text()).toBe(QUESTION);
	});

	it("passes a slow 429 on within askMs", async () => {
		const { serve } = await setup({
			[RULES_URL]: rulesWith({ askMs: 400 }),
			[SEARCH_URL]: delayed(
				150,
				searchAnswer({ status: 429, headers: { "retry-after": "9" } }),
			),
		});
		const response = await serve(
			agentRequest(SEARCH_PATH, { method: "QUERY", body: bytesOf(QUESTION) }),
		);
		expect(response?.status).toBe(429);
		expect(response?.headers.get("retry-after")).toBe("9");
	});

	it("sends the query string to the service unchanged", async () => {
		const query = "q=price%20plans%3F&lang=fr&q=%E2%82%AC";
		const url = `${SEARCH_URL}?${query}`;
		const { serve, pageCalls } = await setup({ [url]: searchAnswer() });
		const response = await serve(agentRequest(`${SEARCH_PATH}?${query}`));
		expect(response?.status).toBe(200);
		expect(pageCalls().map((call) => call.url)).toEqual([url]);
		expect(pageCalls()[0]?.init?.method).toBeUndefined();
	});

	it.each(SEARCH_LOOKALIKES)(
		"keeps headersMs for %s when the rules have a longer askMs",
		async (path) => {
			const { serve } = await setup({
				[RULES_URL]: rulesWith({ askMs: 400 }),
				[`${SITE_URL}${path}?q=price`]: delayed(150, searchAnswer()),
			});
			expect(await serve(agentRequest(`${path}?q=price`))).toBeNull();
		},
	);

	it.each(SEARCH_LOOKALIKES)(
		"serves %s to an agent when it answers within headersMs",
		async (path) => {
			const { serve } = await setup({
				[RULES_URL]: rulesWith({ askMs: 400 }),
				[`${SITE_URL}${path}?q=price`]: searchAnswer(),
			});
			expect((await serve(agentRequest(`${path}?q=price`)))?.status).toBe(200);
		},
	);

	it.each(["/pricing", "/.well-known/ai-catalog.json"])(
		"keeps headersMs for %s when the rules have a longer askMs",
		async (path) => {
			const { serve } = await setup({
				[RULES_URL]: rulesWith({ askMs: 400 }),
				[`${SITE_URL}${path}`]: delayed(150, textAnswer("# Page")),
			});
			expect(await serve(agentRequest(path))).toBeNull();
		},
	);
});

describe("serveAgentPage: answers that are not a 200", () => {
	it("passes a 429 for a GET search on with its Retry-After and body", async () => {
		const body = "# Too many searches";
		const { serve } = await setup({
			[`${SEARCH_URL}?q=a`]: searchAnswer({
				body,
				status: 429,
				headers: { "retry-after": "17" },
			}),
		});
		const response = await serve(browserRequest(`${SEARCH_PATH}?q=a`));
		expect(response?.status).toBe(429);
		expect(response?.headers.get("retry-after")).toBe("17");
		expect(response?.headers.get("content-type")).toBe(
			"text/markdown; charset=utf-8",
		);
		expect(response?.headers.get("cache-control")).toBe("private, no-store");
		expect(response?.headers.get("x-waniwani-agent-page")).toBe("hit");
		expect(await response?.text()).toBe(body);
	});

	it("passes a 429 for a QUERY on with its Retry-After and no body", async () => {
		const { serve } = await setup({
			[SEARCH_URL]: answer(null, {
				status: 429,
				headers: { "retry-after": "5" },
			}),
		});
		const response = await serve(
			agentRequest(SEARCH_PATH, { method: "QUERY", body: bytesOf(QUESTION) }),
		);
		expect(response?.status).toBe(429);
		expect(response?.headers.get("retry-after")).toBe("5");
		expect(response?.headers.has("content-type")).toBe(false);
		expect(await response?.text()).toBe("");
	});

	it("passes a 429 with no Retry-After on without one", async () => {
		const { serve } = await setup({
			[SEARCH_URL]: searchAnswer({ status: 429 }),
		});
		const response = await serve(
			agentRequest(SEARCH_PATH, { method: "QUERY", body: bytesOf(QUESTION) }),
		);
		expect(response?.status).toBe(429);
		expect(response?.headers.has("retry-after")).toBe(false);
	});

	it("passes a 429 whose body is JSON on with no body", async () => {
		const { serve } = await setup({
			[SEARCH_URL]: answer('{"error":"slow down"}', {
				status: 429,
				headers: { "retry-after": "5" },
			}),
		});
		const response = await serve(
			agentRequest(SEARCH_PATH, { method: "QUERY", body: bytesOf(QUESTION) }),
		);
		expect(response?.status).toBe(429);
		expect(response?.headers.get("retry-after")).toBe("5");
		expect(response?.headers.has("content-type")).toBe(false);
		expect(await response?.text()).toBe("");
	});

	it("answers HEAD on search that the service limits with a 429 and no body", async () => {
		const { serve } = await setup({
			[SEARCH_URL]: searchAnswer({
				status: 429,
				headers: { "retry-after": "5" },
			}),
		});
		const response = await serve(
			browserRequest(SEARCH_PATH, { method: "HEAD" }),
		);
		expect(response?.status).toBe(429);
		expect(response?.headers.get("retry-after")).toBe("5");
		expect(response?.body).toBeNull();
	});

	it.each(["/pricing", ...SEARCH_LOOKALIKES])(
		"falls back to the site on a 429 for %s",
		async (path) => {
			const { serve } = await setup({
				[`${SITE_URL}${path}`]: searchAnswer({
					status: 429,
					headers: { "retry-after": "5" },
				}),
			});
			expect(await serve(agentRequest(path))).toBeNull();
		},
	);

	it.each([400, 404, 500, 503])(
		"falls back to the site on a %i for search",
		async (status) => {
			const { serve } = await setup({
				[`${SEARCH_URL}?q=a`]: searchAnswer({
					status,
					headers: { "retry-after": "30" },
				}),
				[SEARCH_URL]: searchAnswer({ status }),
			});
			expect(await serve(agentRequest(`${SEARCH_PATH}?q=a`))).toBeNull();
			const request = agentRequest(SEARCH_PATH, {
				method: "QUERY",
				body: bytesOf(QUESTION),
			});
			expect(await serve(request)).toBeNull();
			expect(await request.text()).toBe(QUESTION);
		},
	);
});

describe("serveAgentPage: content types", () => {
	it.each(JSON_FILES)("serves application/json for %s", async (path) => {
		const { serve } = await setup({ [`${SITE_URL}${path}`]: answer("{}") });
		const response = await serve(agentRequest(path));
		expect(response?.status).toBe(200);
		expect(response?.headers.get("content-type")).toBe("application/json");
	});

	it.each(["/pricing", "/llms.txt", "/"])(
		"falls back to the site when %s answers application/json",
		async (path) => {
			const url = path === "/" ? SITE_URL : `${SITE_URL}${path}`;
			const { serve } = await setup({ [url]: answer("{}") });
			expect(await serve(agentRequest(path))).toBeNull();
		},
	);

	it.each(["application/javascript", "application/json-seq", "image/png"])(
		"falls back to the site when search answers %s",
		async (contentType) => {
			const { serve } = await setup({
				[`${SEARCH_URL}?q=a`]: answer("{}", {
					headers: { "content-type": contentType },
				}),
			});
			expect(await serve(agentRequest(`${SEARCH_PATH}?q=a`))).toBeNull();
		},
	);
});

const header = (key: string, value: string) => [{ key, value }];

function viewerRequest(
	init: {
		method?: string;
		uri?: string;
		querystring?: string;
		userAgent?: string | null;
		accept?: string;
	} = {},
): CloudFrontRequest {
	const headers: CloudFrontRequest["headers"] = { host: header("Host", HOST) };
	const userAgent =
		init.userAgent === undefined ? CHATGPT_USER_UA : init.userAgent;
	if (userAgent !== null) {
		headers["user-agent"] = header("User-Agent", userAgent);
	}
	if (init.accept !== undefined) {
		headers.accept = header("Accept", init.accept);
	}
	return {
		clientIp: "198.51.100.23",
		method: init.method ?? "GET",
		uri: init.uri ?? "/pricing",
		querystring: init.querystring ?? "",
		headers,
	};
}

/** CloudFront replaces the viewer `Host` and `User-Agent`, and with the `CachingOptimized` policy forwards no query string. An origin request policy may forward `Content-Type`. */
function toOrigin(
	viewer: CloudFrontRequest,
	body?: CloudFrontRequest["body"],
	contentType?: string,
): CloudFrontRequest {
	const origin: CloudFrontRequest = {
		...viewer,
		querystring: "",
		headers: {
			host: header("Host", ORIGIN_HOST),
			"user-agent": header("User-Agent", "Amazon CloudFront"),
		},
	};
	if (contentType !== undefined) {
		origin.headers["content-type"] = header("Content-Type", contentType);
	}
	if (body) {
		origin.body = body;
	}
	return origin;
}

const base64 = (text: string) =>
	btoa(String.fromCharCode(...new TextEncoder().encode(text)));

const cloudFrontBody = (
	data = base64(QUESTION),
	overrides: Partial<NonNullable<CloudFrontRequest["body"]>> = {},
): CloudFrontRequest["body"] => ({
	inputTruncated: false,
	action: "read-only",
	encoding: "base64",
	data,
	...overrides,
});

describe("CloudFront: the query string and the agent", () => {
	it("carries the query and the user agent in the mark, so the origin request has both", async () => {
		const url = `${SITE_URL}/pricing?plan=team%20plus&x=3`;
		const { view, serveCloudFront, pageCalls } = await setup({
			[url]: textAnswer("# Pricing"),
		});
		const viewer = viewerRequest({ querystring: "plan=team%20plus&x=3" });
		expect(await view(viewer)).toBeNull();
		expect(viewer.uri).toBe(
			`${PREFIX}html;${encodeURIComponent("plan=team%20plus&x=3")};${encodeURIComponent(CHATGPT_USER_UA)}/${HOST}/pricing`,
		);
		expect(viewer.querystring).toBe("plan=team%20plus&x=3");

		const origin = toOrigin(viewer);
		const result = await serveCloudFront(origin);
		expect(result?.status).toBe("200");
		expect(result?.body).toBe("# Pricing");
		expect(origin.uri).toBe("/pricing");
		expect(pageCalls().map((call) => call.url)).toEqual([url]);
		expect(sentHeaders(pageCalls()[0]).get("x-waniwani-agent")).toBe(
			CHATGPT_USER_UA,
		);
	});

	it("gives each query string its own mark, so CloudFront keys them apart", async () => {
		const { view } = await setup({});
		const a = viewerRequest({ uri: SEARCH_PATH, querystring: "q=a" });
		const b = viewerRequest({ uri: SEARCH_PATH, querystring: "q=b" });
		await view(a);
		await view(b);
		expect(a.uri.startsWith(PREFIX)).toBe(true);
		expect(b.uri.startsWith(PREFIX)).toBe(true);
		expect(a.uri).not.toBe(b.uri);
	});

	it("leaves the query string the origin gets unchanged when the page falls back", async () => {
		const { view, serveCloudFront } = await setup({
			[`${SITE_URL}/pricing?plan=a`]: answer("{}", { status: 500 }),
		});
		const viewer = viewerRequest({ querystring: "plan=a" });
		await view(viewer);
		const origin = { ...toOrigin(viewer), querystring: "kept=1" };
		expect(await serveCloudFront(origin)).toBeNull();
		expect(origin.uri).toBe("/pricing");
		expect(origin.querystring).toBe("kept=1");
	});

	it("serves a mark from relay 0.6.0 with the query string CloudFront forwards and no agent", async () => {
		const url = `${SITE_URL}/pricing?plan=team`;
		const { serveCloudFront, pageCalls } = await setup({
			[url]: textAnswer("# Pricing"),
		});
		const result = await serveCloudFront({
			...toOrigin(viewerRequest()),
			uri: `${PREFIX}html/${HOST}/pricing`,
			querystring: "plan=team",
		});
		expect(result?.body).toBe("# Pricing");
		expect(pageCalls().map((call) => call.url)).toEqual([url]);
		expect(sentHeaders(pageCalls()[0]).has("x-waniwani-agent")).toBe(false);
	});

	it.each([
		`${PREFIX}html;a/${HOST}/pricing`,
		`${PREFIX}html;a;b;c/${HOST}/pricing`,
		`${PREFIX}html;%E0%A4%A;x/${HOST}/pricing`,
	])(
		"gives a malformed mark %s to the origin at the real path",
		async (uri) => {
			const { serveCloudFront, pageCalls } = await setup({});
			const origin = { ...toOrigin(viewerRequest()), uri };
			expect(await serveCloudFront(origin)).toBeNull();
			expect(origin.uri).toBe("/pricing");
			expect(pageCalls()).toEqual([]);
		},
	);

	it("strips a mark a client forged with its own query", async () => {
		const { view } = await setup({});
		const viewer = viewerRequest({
			uri: `${PREFIX}html;evil;evil/${HOST}/pricing`,
			querystring: "plan=a",
		});
		await view(viewer);
		expect(viewer.uri).toBe(
			`${PREFIX}html;${encodeURIComponent("plan=a")};${encodeURIComponent(CHATGPT_USER_UA)}/${HOST}/pricing`,
		);
	});
});

describe("CloudFront: viewer request on /.well-known/search", () => {
	it.each<[string, string, string | null, string | undefined]>([
		["QUERY from a browser", "QUERY", CHROME_UA, BROWSER_ACCEPT],
		["QUERY with no accept", "QUERY", "curl/8.7.1", undefined],
		["QUERY with no user agent", "QUERY", null, undefined],
		["GET from a browser", "GET", CHROME_UA, BROWSER_ACCEPT],
		["HEAD from a browser", "HEAD", CHROME_UA, BROWSER_ACCEPT],
		[
			"GET from an agent that asks for HTML",
			"GET",
			CHATGPT_USER_UA,
			"text/html",
		],
	])("marks a %s for Markdown", async (_label, method, userAgent, accept) => {
		const { view } = await setup({});
		const viewer = viewerRequest({
			method,
			uri: SEARCH_PATH,
			querystring: "q=price",
			userAgent,
			accept,
		});
		expect(await view(viewer)).toBeNull();
		expect(viewer.uri).toBe(
			`${PREFIX}markdown;q%3Dprice;${encodeURIComponent(userAgent ?? "")}/${HOST}${SEARCH_PATH}`,
		);
	});

	it("marks a QUERY on the search path with a trailing slash and keeps the slash in the mark", async () => {
		const { view } = await setup({});
		const viewer = viewerRequest({
			method: "QUERY",
			uri: `${SEARCH_PATH}/`,
			userAgent: CHROME_UA,
		});
		await view(viewer);
		expect(viewer.uri).toBe(
			`${PREFIX}markdown;;${encodeURIComponent(CHROME_UA)}/${HOST}${SEARCH_PATH}/`,
		);
	});

	it.each([
		["QUERY /pricing from an agent", "QUERY", "/pricing", CHATGPT_USER_UA],
		[
			"POST on the search path from an agent",
			"POST",
			SEARCH_PATH,
			CHATGPT_USER_UA,
		],
		["QUERY /.well-known/searchx", "QUERY", "/.well-known/searchx", CHROME_UA],
		[
			"QUERY /.well-known/search/x",
			"QUERY",
			"/.well-known/search/x",
			CHROME_UA,
		],
		[
			"GET /.well-known/searchx from a browser",
			"GET",
			"/.well-known/searchx",
			CHROME_UA,
		],
		["GET /pricing from a browser", "GET", "/pricing", CHROME_UA],
	])(
		"leaves a %s unmarked without reading the site rules",
		async (_label, method, uri, userAgent) => {
			const { view, calls } = await setup({});
			const viewer = viewerRequest({
				method,
				uri,
				userAgent,
				accept: BROWSER_ACCEPT,
			});
			expect(await view(viewer)).toBeNull();
			expect(viewer.uri).toBe(uri);
			expect(calls.map((call) => call.url)).not.toContain(RULES_URL);
			expect(calls.map((call) => call.url)).not.toContain(SEARCH_URL);
		},
	);

	it("answers a blocked agent's QUERY with 403", async () => {
		const { view } = await setup({});
		const viewer = viewerRequest({
			method: "QUERY",
			uri: SEARCH_PATH,
			userAgent: GPTBOT_UA,
		});
		const result = await view(viewer);
		expect(result?.status).toBe("403");
		expect(result?.body).toBe("Forbidden");
		expect(result?.headers["x-waniwani-blocked"]).toEqual([
			{ key: "X-Waniwani-Blocked", value: "1" },
		]);
		expect(viewer.uri).toBe(SEARCH_PATH);
	});

	it("leaves a QUERY with x-waniwani-render unmarked", async () => {
		const { view } = await setup({});
		const viewer = viewerRequest({
			method: "QUERY",
			uri: SEARCH_PATH,
			userAgent: CHROME_UA,
		});
		viewer.headers["x-waniwani-render"] = header("X-Waniwani-Render", "1");
		expect(await view(viewer)).toBeNull();
		expect(viewer.uri).toBe(SEARCH_PATH);
	});

	it("leaves a QUERY unmarked when the site does not list the search path", async () => {
		const { view } = await setup({
			[RULES_URL]: rulesWith({}, { enabled: true, paths: ["/pricing"] }),
		});
		const viewer = viewerRequest({
			method: "QUERY",
			uri: SEARCH_PATH,
			userAgent: CHROME_UA,
		});
		expect(await view(viewer)).toBeNull();
		expect(viewer.uri).toBe(SEARCH_PATH);
	});
});

describe("CloudFront: origin request on /.well-known/search", () => {
	async function markedQuery(
		routes: Record<string, Handler>,
		init: { uri?: string; querystring?: string } = {},
	) {
		const context = await setup(routes);
		const viewer = viewerRequest({
			method: "QUERY",
			uri: init.uri ?? SEARCH_PATH,
			querystring: init.querystring ?? "",
			userAgent: CHROME_UA,
			accept: BROWSER_ACCEPT,
		});
		await context.view(viewer);
		expect(viewer.uri.startsWith(`${PREFIX}markdown;`)).toBe(true);
		return { ...context, viewer };
	}

	it("forwards a base64 body as a QUERY with the content type the origin request has", async () => {
		const { viewer, serveCloudFront, pageCalls } = await markedQuery({
			[SEARCH_URL]: searchAnswer(),
		});
		const origin = toOrigin(
			viewer,
			cloudFrontBody(base64(JSON_QUESTION)),
			"application/json; charset=utf-8",
		);
		const result = await serveCloudFront(origin);
		expect(result?.status).toBe("200");
		expect(result?.statusDescription).toBe("OK");
		expect(result?.body).toBe(SEARCH_ANSWER);
		expect(result?.headers["content-type"]).toEqual([
			{ key: "Content-Type", value: "text/markdown; charset=utf-8" },
		]);
		expect(origin.uri).toBe(SEARCH_PATH);
		const call = pageCalls()[0];
		expect(pageCalls().map((entry) => entry.url)).toEqual([SEARCH_URL]);
		expect(call?.init?.method).toBe("QUERY");
		expect(sentText(call)).toBe(JSON_QUESTION);
		expect(sentHeaders(call).get("content-type")).toBe(
			"application/json; charset=utf-8",
		);
		expect(sentHeaders(call).get("accept")).toBe("text/markdown");
		expect(sentHeaders(call).get("x-waniwani-agent")).toBe(CHROME_UA);
	});

	it("sends text/plain when the origin request has no content type", async () => {
		const { viewer, serveCloudFront, pageCalls } = await markedQuery({
			[SEARCH_URL]: searchAnswer(),
		});
		const result = await serveCloudFront(toOrigin(viewer, cloudFrontBody()));
		expect(result?.status).toBe("200");
		expect(sentHeaders(pageCalls()[0]).get("content-type")).toBe("text/plain");
		expect(sentText(pageCalls()[0])).toBe(QUESTION);
	});

	it("forwards a body that CloudFront passes as text, byte for byte", async () => {
		const { viewer, serveCloudFront, pageCalls } = await markedQuery({
			[SEARCH_URL]: searchAnswer(),
		});
		const text = "Prix en € ?";
		await serveCloudFront(
			toOrigin(
				viewer,
				cloudFrontBody(text, { encoding: "text" }),
				"text/plain",
			),
		);
		expect(sentBytes(pageCalls()[0])).toEqual(Array.from(bytesOf(text)));
	});

	it("forwards the query string from the mark with the QUERY", async () => {
		const url = `${SEARCH_URL}?lang=fr`;
		const { viewer, serveCloudFront, pageCalls } = await markedQuery(
			{ [url]: searchAnswer() },
			{ querystring: "lang=fr" },
		);
		const result = await serveCloudFront(toOrigin(viewer, cloudFrontBody()));
		expect(result?.status).toBe("200");
		expect(pageCalls().map((call) => call.url)).toEqual([url]);
	});

	it("forwards a QUERY marked with a trailing slash to the search path", async () => {
		const { viewer, serveCloudFront, pageCalls } = await markedQuery(
			{ [SEARCH_URL]: searchAnswer() },
			{ uri: `${SEARCH_PATH}/` },
		);
		const origin = toOrigin(viewer, cloudFrontBody());
		const result = await serveCloudFront(origin);
		expect(result?.status).toBe("200");
		expect(origin.uri).toBe(`${SEARCH_PATH}/`);
		expect(pageCalls().map((call) => call.url)).toEqual([SEARCH_URL]);
	});

	it("forwards a body of exactly the cap", async () => {
		const { viewer, serveCloudFront, pageCalls } = await markedQuery({
			[SEARCH_URL]: searchAnswer(),
		});
		const body = "q".repeat(CAP);
		const result = await serveCloudFront(
			toOrigin(viewer, cloudFrontBody(body, { encoding: "text" })),
		);
		expect(result?.status).toBe("200");
		expect(sentText(pageCalls()[0])).toBe(body);
	});

	it.each([
		["no body, because Include body is off", undefined],
		[
			"a body CloudFront cut",
			cloudFrontBody(base64(QUESTION), { inputTruncated: true }),
		],
		["an empty body", cloudFrontBody("")],
		["a body that is not base64", cloudFrontBody("!!!")],
		[
			"a body one byte over the cap",
			cloudFrontBody("q".repeat(CAP + 1), { encoding: "text" }),
		],
	])("gives %s to the origin at the real path", async (_label, body) => {
		const { viewer, serveCloudFront, pageCalls } = await markedQuery({
			[SEARCH_URL]: searchAnswer(),
		});
		const origin = toOrigin(viewer, body);
		expect(await serveCloudFront(origin)).toBeNull();
		expect(origin.uri).toBe(SEARCH_PATH);
		expect(pageCalls()).toEqual([]);
	});

	it("passes a 429 on with its Retry-After and body", async () => {
		const { viewer, serveCloudFront } = await markedQuery({
			[SEARCH_URL]: searchAnswer({
				body: "# Slow down",
				status: 429,
				headers: { "retry-after": "12" },
			}),
		});
		const result = await serveCloudFront(toOrigin(viewer, cloudFrontBody()));
		expect(result?.status).toBe("429");
		expect(result?.statusDescription).toBe("Too Many Requests");
		expect(result?.headers["retry-after"]).toEqual([
			{ key: "Retry-After", value: "12" },
		]);
		expect(result?.body).toBe("# Slow down");
	});

	it("passes a 429 with no body on without a body", async () => {
		const { viewer, serveCloudFront } = await markedQuery({
			[SEARCH_URL]: answer(null, {
				status: 429,
				headers: { "retry-after": "3" },
			}),
		});
		const result = await serveCloudFront(toOrigin(viewer, cloudFrontBody()));
		expect(result?.status).toBe("429");
		expect(result?.body).toBeUndefined();
		expect(result?.headers["content-type"]).toBeUndefined();
		expect(result?.headers["retry-after"]).toEqual([
			{ key: "Retry-After", value: "3" },
		]);
	});

	it("falls back to the origin on a 500", async () => {
		const { viewer, serveCloudFront } = await markedQuery({
			[SEARCH_URL]: searchAnswer({ status: 500 }),
		});
		const origin = toOrigin(viewer, cloudFrontBody());
		expect(await serveCloudFront(origin)).toBeNull();
		expect(origin.uri).toBe(SEARCH_PATH);
	});

	it("serves a browser's marked GET with a GET for Markdown", async () => {
		const url = `${SEARCH_URL}?q=price`;
		const { view, serveCloudFront, pageCalls } = await setup({
			[url]: searchAnswer(),
		});
		const viewer = viewerRequest({
			uri: SEARCH_PATH,
			querystring: "q=price",
			userAgent: CHROME_UA,
			accept: BROWSER_ACCEPT,
		});
		await view(viewer);
		const result = await serveCloudFront(toOrigin(viewer));
		expect(result?.status).toBe("200");
		expect(result?.body).toBe(SEARCH_ANSWER);
		const call = pageCalls()[0];
		expect(pageCalls().map((entry) => entry.url)).toEqual([url]);
		expect(call?.init?.method).toBeUndefined();
		expect(sentHeaders(call).get("accept")).toBe("text/markdown");
	});

	it("serves a browser's marked HEAD with a GET and no body", async () => {
		const url = `${SEARCH_URL}?q=price`;
		const { view, serveCloudFront, pageCalls } = await setup({
			[url]: searchAnswer(),
		});
		const viewer = viewerRequest({
			method: "HEAD",
			uri: SEARCH_PATH,
			querystring: "q=price",
			userAgent: CHROME_UA,
		});
		await view(viewer);
		const result = await serveCloudFront(toOrigin(viewer));
		expect(result?.status).toBe("200");
		expect(result?.body).toBeUndefined();
		expect(pageCalls()[0]?.init?.method).toBeUndefined();
	});

	it("gives a marked QUERY for a page path to the origin", async () => {
		const { serveCloudFront, pageCalls } = await setup({
			[`${SITE_URL}/pricing`]: textAnswer("# Pricing"),
		});
		const origin = {
			...toOrigin(viewerRequest({ method: "QUERY" }), cloudFrontBody()),
			uri: `${PREFIX}markdown;;/${HOST}/pricing`,
		};
		expect(await serveCloudFront(origin)).toBeNull();
		expect(origin.uri).toBe("/pricing");
		expect(pageCalls()).toEqual([]);
	});

	it("gives a marked POST on the search path to the origin", async () => {
		const { serveCloudFront, pageCalls } = await setup({
			[SEARCH_URL]: searchAnswer(),
		});
		const origin = {
			...toOrigin(viewerRequest({ method: "POST" }), cloudFrontBody()),
			uri: `${PREFIX}markdown;;/${HOST}${SEARCH_PATH}`,
		};
		expect(await serveCloudFront(origin)).toBeNull();
		expect(origin.uri).toBe(SEARCH_PATH);
		expect(pageCalls()).toEqual([]);
	});
});
