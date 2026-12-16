import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
const PAGES_URL = `${API_URL}/api/v2/agent-traffic/serve/${INGEST_TOKEN}/pages`;
const HOST = "www.example.com";
const PATH = "/.well-known/poppy.json";
const POPPY_URL = `${PAGES_URL}/${HOST}${PATH}`;
const DOCUMENT = '{"protocol_version":"1.0"}';

const MUSE_BROWSER_UA =
	"Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36";
const CHROME_ACCEPT =
	"text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7";

const siteRules = (
	options: { blocked?: string[]; enabled?: boolean; paths?: string[] } = {},
): Handler => {
	const { blocked = [], enabled = true, paths = [PATH] } = options;
	return () =>
		Response.json({
			success: true,
			message: "success",
			data: {
				version: 1,
				pagesUrl: PAGES_URL,
				userAgentTokens: ["chatgpt-user"],
				deadlines: { headersMs: 50, bodyMs: 50 },
				maxBodyBytes: 64,
				sites: [
					{
						hostname: HOST,
						blockedUserAgentTokens: blocked,
						agentPages: { enabled, paths },
					},
				],
			},
		});
};

const poppyDocument: Handler = () =>
	new Response(DOCUMENT, {
		headers: { "content-type": "text/plain; charset=utf-8" },
	});

const slow =
	(ms: number, handler: Handler): Handler =>
	async (...call) => {
		await new Promise((resolve) => setTimeout(resolve, ms));
		return handler(...call);
	};

async function setup(routes: Record<string, Handler> = {}) {
	const relay = await freshRelay();
	const { calls } = stubFetch({
		[RULES_URL]: siteRules(),
		[POPPY_URL]: poppyDocument,
		...routes,
	});
	const options = { key: KEY, apiUrl: API_URL };
	return {
		get: (
			init: { path?: string; method?: string; headers?: HeadersInit } = {},
		) =>
			relay.serveAgentPage(
				new Request(`https://${HOST}${init.path ?? PATH}`, {
					method: init.method ?? "GET",
					headers: {
						"user-agent": MUSE_BROWSER_UA,
						accept: CHROME_ACCEPT,
						...init.headers,
					},
				}),
				options,
			),
		view: (request: CloudFrontRequest) =>
			relay.handleViewerRequest(request, options),
		serveOrigin: (request: CloudFrontRequest) =>
			relay.serveAgentPage(request, options),
		pageFetches: () => calls.filter((call) => call.url.startsWith(PAGES_URL)),
	};
}

const viewerRequest = (uri = PATH): CloudFrontRequest => ({
	clientIp: "198.51.100.23",
	method: "GET",
	uri,
	querystring: "",
	headers: {
		host: [{ key: "Host", value: HOST }],
		"user-agent": [{ key: "User-Agent", value: MUSE_BROWSER_UA }],
		accept: [{ key: "Accept", value: CHROME_ACCEPT }],
	},
});

beforeEach(() => {
	vi.stubEnv("WANIWANI_AGENT_TRAFFIC_KEY", "");
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
});

describe("/.well-known/poppy.json", () => {
	it("goes to a browser", async () => {
		const { get } = await setup();
		const response = await get();
		expect(response?.status).toBe(200);
		expect(response?.headers.get("x-waniwani-agent-page")).toBe("hit");
		expect(await response?.text()).toBe(DOCUMENT);
	});

	it("goes to a client with no accept header and no known user agent", async () => {
		const { get } = await setup();
		const response = await get({
			headers: { "user-agent": "node", accept: "" },
		});
		expect(await response?.text()).toBe(DOCUMENT);
	});

	it("answers HEAD without a body", async () => {
		const { get } = await setup();
		const response = await get({ method: "HEAD" });
		expect(response?.status).toBe(200);
		expect(await response?.text()).toBe("");
	});

	it("comes from the site when Waniwani has no document for it", async () => {
		const { get } = await setup({
			[POPPY_URL]: () => new Response("Not found", { status: 404 }),
		});
		expect(await get()).toBeNull();
	});

	it.each([
		["agent pages are off", siteRules({ enabled: false })],
		["the path is not on the list", siteRules({ paths: ["/pricing"] })],
	])("comes from the site when %s", async (_name, rules) => {
		const { get, pageFetches } = await setup({ [RULES_URL]: rules });
		expect(await get()).toBeNull();
		expect(pageFetches()).toHaveLength(0);
	});

	it("is refused to a blocked user agent", async () => {
		const { get } = await setup({
			[RULES_URL]: siteRules({ blocked: ["muse-personalagent"] }),
		});
		const response = await get({
			headers: { "user-agent": "Muse-PersonalAgent/0.3" },
		});
		expect(response?.status).toBe(403);
	});

	it.each([
		["a POST", { method: "POST" }],
		["a QUERY", { method: "QUERY" }],
		["a longer path", { path: `${PATH}/x` }],
		["a lookalike path", { path: "/.well-known/poppy.jsonx" }],
	])("leaves %s from a browser to the site", async (_name, init) => {
		const { get, pageFetches } = await setup({
			[RULES_URL]: siteRules({ paths: ["/*"] }),
		});
		expect(await get(init)).toBeNull();
		expect(pageFetches()).toHaveLength(0);
	});

	it("goes to a browser on CloudFront", async () => {
		const { view, serveOrigin } = await setup();
		const request = viewerRequest();
		expect(await view(request)).toBeNull();
		expect(request.uri).not.toBe(PATH);
		const result = await serveOrigin(request);
		expect(result?.status).toBe("200");
		expect(result?.body).toBe(DOCUMENT);
		expect(request.uri).toBe(PATH);
	});

	it("leaves a page request of a browser unmarked on CloudFront", async () => {
		const { view } = await setup({
			[RULES_URL]: siteRules({ paths: ["/*"] }),
		});
		const request = viewerRequest("/pricing");
		await view(request);
		expect(request.uri).toBe("/pricing");
	});

	it("waits for slow site rules and a slow document on a cold server", async () => {
		const { get } = await setup({
			[RULES_URL]: slow(600, siteRules()),
			[POPPY_URL]: slow(200, poppyDocument),
		});
		expect(await (await get())?.text()).toBe(DOCUMENT);
	});

	it("loads the site rules again at once after a failed load", async () => {
		let failed = false;
		const { get } = await setup({
			[RULES_URL]: (...call) => {
				if (failed) {
					return siteRules()(...call);
				}
				failed = true;
				return new Response(null, { status: 503 });
			},
		});
		expect(await get()).toBeNull();
		expect(await (await get())?.text()).toBe(DOCUMENT);
	});

	it("does not make an agent on another path wait for the same slow rules", async () => {
		const { get } = await setup({
			[RULES_URL]: slow(900, siteRules({ paths: ["/*"] })),
		});
		const poppy = get();
		const started = performance.now();
		expect(
			await get({
				path: "/pricing",
				headers: { "user-agent": "ChatGPT-User/1.0" },
			}),
		).toBeNull();
		expect(performance.now() - started).toBeLessThan(700);
		expect(await (await poppy)?.text()).toBe(DOCUMENT);
	});

	it("answers on CloudFront when the first site rules are slow", async () => {
		const { view } = await setup({ [RULES_URL]: slow(600, siteRules()) });
		const request = viewerRequest();
		await view(request);
		expect(request.uri).not.toBe(PATH);
	});
});
