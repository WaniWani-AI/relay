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
const DOCUMENT = '{"version":"1.0"}';
const CATALOG_PATHS = [
	"/.well-known/ai-catalog.json",
	"/.well-known/mcp.json",
	"/.well-known/mcp/server-card.json",
];

const CHROME_UA =
	"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36";
const CHROME_ACCEPT = "text/html,application/xhtml+xml,*/*;q=0.8";

const siteRules = (blocked: string[] = []): Handler => {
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
						agentPages: { enabled: true, paths: ["/*"] },
					},
				],
			},
		});
};

const catalogDocument: Handler = () =>
	new Response(DOCUMENT, {
		headers: { "content-type": "application/json; charset=utf-8" },
	});

const slow =
	(ms: number, handler: Handler): Handler =>
	async (...call) => {
		await new Promise((resolve) => setTimeout(resolve, ms));
		return handler(...call);
	};

async function setup(path: string, routes: Record<string, Handler> = {}) {
	const relay = await freshRelay();
	const { calls } = stubFetch({
		[RULES_URL]: siteRules(),
		[`${PAGES_URL}/${HOST}${path}`]: catalogDocument,
		...routes,
	});
	const options = { key: KEY, apiUrl: API_URL };
	return {
		get: (init: { path?: string; headers?: Record<string, string> } = {}) =>
			relay.serveAgentPage(
				new Request(`https://${HOST}${init.path ?? path}`, {
					headers: {
						"user-agent": CHROME_UA,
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

const viewerRequest = (
	uri: string,
	headers: Record<string, string> = {},
): CloudFrontRequest => ({
	clientIp: "198.51.100.23",
	method: "GET",
	uri,
	querystring: "",
	headers: {
		host: [{ key: "Host", value: HOST }],
		"user-agent": [
			{ key: "User-Agent", value: headers["user-agent"] ?? CHROME_UA },
		],
		accept: [{ key: "Accept", value: CHROME_ACCEPT }],
		...Object.fromEntries(
			Object.entries(headers)
				.filter(([name]) => name !== "user-agent")
				.map(([name, value]) => [name, [{ key: name, value }]]),
		),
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

describe.each(CATALOG_PATHS)("%s", (path) => {
	it.each([
		["a browser", CHROME_UA],
		["a catalog crawler on no list", "mcpsee-crawler/1.0"],
		["a search crawler", "Mozilla/5.0 (compatible; Googlebot/2.1)"],
	])("goes to %s as JSON", async (_name, userAgent) => {
		const { get, pageFetches } = await setup(path);
		const response = await get({ headers: { "user-agent": userAgent } });
		expect(response?.status).toBe(200);
		expect(response?.headers.get("content-type")).toBe(
			"application/json; charset=utf-8",
		);
		expect(await response?.text()).toBe(DOCUMENT);
		const sent = new Headers(pageFetches()[0]?.init?.headers);
		expect(sent.get("accept")).toBe("application/json");
	});

	it("comes from the site when Waniwani has no file for it", async () => {
		const { get } = await setup(path, {
			[`${PAGES_URL}/${HOST}${path}`]: () =>
				new Response("Not found", { status: 404 }),
		});
		expect(await get()).toBeNull();
	});

	it("comes from the site for a render request", async () => {
		const { get, pageFetches } = await setup(path);
		expect(await get({ headers: { "x-waniwani-render": "1" } })).toBeNull();
		expect(pageFetches()).toHaveLength(0);
	});

	it("is refused to a blocked user agent", async () => {
		const { get } = await setup(path, {
			[RULES_URL]: siteRules(["mcpsee"]),
		});
		const response = await get({
			headers: { "user-agent": "mcpsee-crawler/1.0" },
		});
		expect(response?.status).toBe(403);
	});

	it("leaves a lookalike path to the site", async () => {
		const { get, pageFetches } = await setup(path);
		expect(await get({ path: `${path}x` })).toBeNull();
		expect(pageFetches()).toHaveLength(0);
	});

	it("waits for slow site rules and a slow file on a cold server", async () => {
		const { get } = await setup(path, {
			[RULES_URL]: slow(600, siteRules()),
			[`${PAGES_URL}/${HOST}${path}`]: slow(200, catalogDocument),
		});
		expect(await (await get())?.text()).toBe(DOCUMENT);
	});

	it("goes to a browser on CloudFront", async () => {
		const { view, serveOrigin } = await setup(path);
		const request = viewerRequest(path);
		expect(await view(request)).toBeNull();
		expect(request.uri).not.toBe(path);
		const result = await serveOrigin(request);
		expect(result?.status).toBe("200");
		expect(result?.body).toBe(DOCUMENT);
		expect(request.uri).toBe(path);
	});

	it("is left unmarked on CloudFront for a render request", async () => {
		const { view } = await setup(path);
		const request = viewerRequest(path, { "x-waniwani-render": "1" });
		expect(await view(request)).toBeNull();
		expect(request.uri).toBe(path);
	});

	it("is refused to a blocked user agent on CloudFront", async () => {
		const { view } = await setup(path, {
			[RULES_URL]: siteRules(["mcpsee"]),
		});
		const result = await view(
			viewerRequest(path, { "user-agent": "mcpsee-crawler/1.0" }),
		);
		expect(result?.status).toBe("403");
	});
});
