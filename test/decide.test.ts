import { describe, expect, it, vi } from "vitest";
import { decide, isCrawler } from "../src/logic";
import agents from "../src/logic/agents.generated.json";
import { isAgentIp } from "../src/logic/decide";
import ranges from "../src/logic/ip-ranges.generated.json";

const ua = (userAgent: string) =>
	decide({ headers: { "user-agent": userAgent }, ip: null });

describe("decide: user agent tokens", () => {
	it.each([
		"Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Claude-User/1.0; +Claude-User@anthropic.com)",
		"Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0; +https://openai.com/bot",
		"Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)",
		"Mozilla/5.0 (compatible; OAI-SearchBot/1.0; +https://openai.com/searchbot)",
		"Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ClaudeBot/1.0; +claudebot@anthropic.com)",
		"Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; PerplexityBot/1.0; +https://perplexity.ai/perplexitybot)",
		"Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Perplexity-User/1.0; +https://perplexity.ai/perplexity-user)",
		"CCBot/2.0 (https://commoncrawl.org/faq/)",
		"DuckAssistBot/1.2; (+http://duckduckgo.com/duckassistbot.html)",
		"Datenbank Crawler",
		"CLAUDE-USER",
	])("matches %s", (userAgent) => {
		expect(ua(userAgent)).toBe(true);
	});

	it.each([
		"Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Googlebot/2.1; +http://www.google.com/bot.html) Chrome/130.0.6723.69 Safari/537.36",
		"Googlebot/2.1 (+http://www.google.com/bot.html)",
		"Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm) Chrome/116.0.1938.76 Safari/537.36",
		"Mozilla/5.0 (compatible; YandexBot/3.0; +http://yandex.com/bots)",
		"DuckDuckBot/1.1; (+http://duckduckgo.com/duckduckbot.html)",
		"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
		"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0",
		"Mozilla/5.0 (Macintosh; Intel Mac OS X 14.6; rv:131.0) Gecko/20100101 Firefox/131.0",
		"Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
		"Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36",
		"curl/8.7.1",
		"Wget/1.24.5",
		"python-requests/2.32.3",
		"Mozilla/5.0+(compatible; UptimeRobot/2.0; http://www.uptimerobot.com/)",
		"Pingdom.com_bot_version_1.4_(http://www.pingdom.com/)",
		"Mozilla/5.0 (compatible; AhrefsBot/7.0; +http://ahrefs.com/robot/)",
		"Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)",
		"facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)",
		"",
	])("does not match %s", (userAgent) => {
		expect(ua(userAgent)).toBe(false);
	});

	it("keeps the token list lowercase and free of classic indexers", () => {
		for (const token of agents.tokens) {
			expect(token).toBe(token.toLowerCase());
		}
		for (const indexer of [
			"googlebot",
			"bingbot",
			"yandexbot",
			"duckduckbot",
			"baiduspider",
		]) {
			expect(agents.tokens).not.toContain(indexer);
		}
	});
});

describe("decide: headers", () => {
	it("matches on signature-agent alone", () => {
		expect(
			decide({
				headers: {
					"signature-agent": '"https://chatgpt.com"',
					"user-agent": "Mozilla/5.0 Chrome/130",
				},
				ip: null,
			}),
		).toBe(true);
	});

	it("matches on a dpop header", () => {
		expect(decide({ headers: { dpop: "eyJhbGciOi" }, ip: null })).toBe(true);
	});

	it("matches on the DPoP authorization scheme in any case", () => {
		expect(decide({ headers: { authorization: "DPoP" }, ip: null })).toBe(true);
		expect(decide({ headers: { authorization: "dpop" }, ip: null })).toBe(true);
		expect(decide({ headers: { authorization: "Bearer" }, ip: null })).toBe(
			false,
		);
	});
});

describe("decide: IP ranges", () => {
	const browser = {
		"user-agent": "Mozilla/5.0 (Macintosh) Chrome/130.0.0.0 Safari/537.36",
	};
	const at = (ip: string | null) => decide({ headers: browser, ip });

	it("matches IPv4 addresses inside a published range", () => {
		expect(ranges.sources.flatMap((source) => source.ipv4)).toContain(
			"20.171.206.0/24",
		);
		expect(at("20.171.206.0")).toBe(true);
		expect(at("20.171.206.77")).toBe(true);
		expect(at("20.171.206.255")).toBe(true);
	});

	it("does not match IPv4 addresses just outside a range", () => {
		expect(at("20.171.205.255")).toBe(false);
		expect(at("20.171.208.0")).toBe(false);
		expect(at("8.8.8.8")).toBe(false);
		expect(at("203.0.113.9")).toBe(false);
	});

	it("matches IPv6 addresses inside a published range", () => {
		expect(ranges.sources.flatMap((source) => source.ipv6)).toContain(
			"2600:1f28:365:8000::/56",
		);
		expect(at("2600:1f28:365:80ab::1")).toBe(true);
		expect(at("2600:1f28:365:80ff:ffff:ffff:ffff:ffff")).toBe(true);
		expect(at("2600:1f28:365:8100::1")).toBe(false);
		expect(at("2001:db8::1")).toBe(false);
	});

	it("matches an IPv4-mapped IPv6 address against the IPv4 ranges", () => {
		expect(at("::ffff:20.171.206.77")).toBe(true);
		expect(at("::ffff:8.8.8.8")).toBe(false);
	});

	it("ignores garbage and missing addresses", () => {
		for (const ip of [
			null,
			"",
			"unknown",
			"999.1.1.1",
			"1.2.3",
			"::::",
			"gggg::1",
			"20.171.206.77:443",
		]) {
			expect(at(ip)).toBe(false);
		}
	});
});

describe("the published ranges", () => {
	it("match the network address of every range in the data file", () => {
		const cidrs = ranges.sources.flatMap((source) => [
			...source.ipv4,
			...source.ipv6,
		]);
		expect(cidrs.length).toBeGreaterThan(100);
		for (const cidr of cidrs) {
			expect(isAgentIp(cidr.split("/")[0] ?? ""), cidr).toBe(true);
		}
	});
});

const CHATGPT_USER_UA =
	"Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0; +https://openai.com/bot";
const CLAUDE_USER_UA =
	"Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Claude-User/1.0; +Claude-User@anthropic.com)";
const GPTBOT_UA =
	"Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)";
const CLAUDEBOT_UA =
	"Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ClaudeBot/1.0; +claudebot@anthropic.com)";
const CHROME_UA = "Mozilla/5.0 (Macintosh) Chrome/130.0.0.0 Safari/537.36";
const CHATGPT_USER_IP = "4.151.71.177";
const GPTBOT_IP = "4.227.36.5";
const CCBOT_IPV6 = "2600:1f28:365:80ab::1";
const PERSON_IP = "198.51.100.23";

type Kind = { agent: boolean; crawler: boolean };

const CRAWLER: Kind = { agent: true, crawler: true };
const ACTS_FOR_USER: Kind = { agent: true, crawler: false };
const NOT_AN_AGENT: Kind = { agent: false, crawler: false };

const kindOf = (
	headers: Record<string, string>,
	ip: string | null = null,
	useBundled = true,
): Kind => {
	const input = { headers, ip, useBundled };
	return { agent: decide(input), crawler: isCrawler(input) };
};

const crawlerUa = (userAgent: string, useBundled = true) =>
	isCrawler({ headers: { "user-agent": userAgent }, ip: null, useBundled });

describe("decide and isCrawler: the bundled lists", () => {
	it.each([
		["ChatGPT-User", CHATGPT_USER_UA],
		["Claude-User", CLAUDE_USER_UA],
		[
			"Perplexity-User",
			"Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Perplexity-User/1.0; +https://perplexity.ai/perplexity-user)",
		],
		["MistralAI-User", "Mozilla/5.0 (compatible; MistralAI-User/1.0)"],
		[
			"DuckAssistBot",
			"DuckAssistBot/1.2; (+http://duckduckgo.com/duckassistbot.html)",
		],
	])("%s acts for a user", (_name, userAgent) => {
		expect(kindOf({ "user-agent": userAgent })).toEqual(ACTS_FOR_USER);
	});

	it.each([
		["GPTBot", GPTBOT_UA],
		["ClaudeBot", CLAUDEBOT_UA],
		[
			"PerplexityBot",
			"Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; PerplexityBot/1.0; +https://perplexity.ai/perplexitybot)",
		],
		["OAI-SearchBot", "Mozilla/5.0 (compatible; OAI-SearchBot/1.0)"],
		["CCBot", "CCBot/2.0 (https://commoncrawl.org/faq/)"],
		["ClaudeBot in capitals", "CLAUDEBOT/1.0"],
		["a crawler token with a space", "Datenbank Crawler"],
	])("%s is a crawler", (_name, userAgent) => {
		expect(kindOf({ "user-agent": userAgent })).toEqual(CRAWLER);
	});

	it.each([
		["Diffbot-User", "Mozilla/5.0 (compatible; Diffbot-User/1.0)"],
		[
			"AI2Bot-DeepResearchEval",
			"Mozilla/5.0 (compatible; AI2Bot-DeepResearchEval/1.0)",
		],
	])(
		"%s, a token the bot list keeps off the crawler list, acts for a user",
		(_name, userAgent) => {
			expect(kindOf({ "user-agent": userAgent })).toEqual(ACTS_FOR_USER);
		},
	);

	it.each([
		["Diffbot", "Mozilla/5.0 (compatible; Diffbot/0.1)"],
		["AI2Bot", "Mozilla/5.0 (compatible; AI2Bot/1.0)"],
		["AI2Bot-Dolma, a longer crawler token", "AI2Bot-Dolma/1.0"],
	])("%s, the crawler token alone, is a crawler", (_name, userAgent) => {
		expect(kindOf({ "user-agent": userAgent })).toEqual(CRAWLER);
	});

	it.each<[string, string, Kind]>([
		[
			"ChatGPT-User beside GPTBot",
			"ChatGPT-User/1.0 GPTBot/1.2",
			ACTS_FOR_USER,
		],
		[
			"GPTBot before ChatGPT-User",
			"GPTBot/1.2 ChatGPT-User/1.0",
			ACTS_FOR_USER,
		],
		[
			"Claude-User beside ClaudeBot",
			"ClaudeBot/1.0 Claude-User/1.0",
			ACTS_FOR_USER,
		],
		[
			"OAI-SearchBot, longer than Claude-User",
			"Claude-User/1.0 OAI-SearchBot/1.0",
			CRAWLER,
		],
		[
			"OAI-SearchBot after Claude-User, in the other order",
			"OAI-SearchBot/1.0 Claude-User/1.0",
			CRAWLER,
		],
	])("the longest of two tokens decides: %s", (_name, userAgent, expected) => {
		expect(kindOf({ "user-agent": userAgent })).toEqual(expected);
	});

	it("isCrawler is true only when the longest token is a crawler token", () => {
		expect(crawlerUa("Diffbot/0.1")).toBe(true);
		expect(crawlerUa("Diffbot-User/1.0")).toBe(false);
		expect(crawlerUa("AI2Bot-DeepResearchEval")).toBe(false);
		expect(crawlerUa("ChatGPT-User GPTBot")).toBe(false);
		expect(crawlerUa("Claude-User OAI-SearchBot")).toBe(true);
		expect(crawlerUa(CHROME_UA)).toBe(false);
		expect(crawlerUa("")).toBe(false);
	});

	it("isCrawler is false with no user agent and no IP", () => {
		expect(isCrawler({ headers: {}, ip: null, useBundled: true })).toBe(false);
		expect(isCrawler({ headers: {}, ip: null })).toBe(false);
	});

	it("finds no agent in a browser with no agent signal, from a person's IP", () => {
		expect(kindOf({ "user-agent": CHROME_UA }, PERSON_IP)).toEqual(
			NOT_AN_AGENT,
		);
		expect(kindOf({})).toEqual(NOT_AN_AGENT);
	});

	it.each([
		[
			"a signature-agent header",
			{ "signature-agent": '"https://chatgpt.com"' },
		],
		["a dpop header", { dpop: "eyJhbGciOi" }],
		["the DPoP authorization scheme", { authorization: "DPoP" }],
		["the DPoP authorization scheme in lowercase", { authorization: "dpop" }],
	])("a browser user agent with %s acts for a user", (_name, extra) => {
		expect(kindOf({ "user-agent": CHROME_UA, ...extra })).toEqual(
			ACTS_FOR_USER,
		);
		expect(kindOf({ "user-agent": CHROME_UA, ...extra }, PERSON_IP)).toEqual(
			ACTS_FOR_USER,
		);
		expect(
			kindOf({ "user-agent": CHROME_UA, ...extra }, CHATGPT_USER_IP),
		).toEqual(ACTS_FOR_USER);
	});

	it("an authorization header that only starts with DPoP makes no agent", () => {
		expect(
			kindOf({ "user-agent": CHROME_UA, authorization: "DPoP eyJhbGciOi" }),
		).toEqual(NOT_AN_AGENT);
		expect(
			kindOf({ "user-agent": CHROME_UA, authorization: "Bearer DPoP" }),
		).toEqual(NOT_AN_AGENT);
	});

	it("a crawler user agent that signs its request stays a crawler", () => {
		expect(
			kindOf({
				"user-agent": CLAUDEBOT_UA,
				"signature-agent": '"https://claude.ai"',
			}),
		).toEqual(CRAWLER);
		expect(kindOf({ "user-agent": GPTBOT_UA, dpop: "x" })).toEqual(CRAWLER);
		expect(kindOf({ "user-agent": GPTBOT_UA, authorization: "DPoP" })).toEqual(
			CRAWLER,
		);
	});

	it("a browser from a ChatGPT-User range acts for a user", () => {
		expect(kindOf({ "user-agent": CHROME_UA }, CHATGPT_USER_IP)).toEqual(
			ACTS_FOR_USER,
		);
		expect(kindOf({}, CHATGPT_USER_IP)).toEqual(ACTS_FOR_USER);
	});

	it("a browser from a GPTBot range is a crawler", () => {
		expect(kindOf({ "user-agent": CHROME_UA }, GPTBOT_IP)).toEqual(CRAWLER);
		expect(kindOf({}, GPTBOT_IP)).toEqual(CRAWLER);
	});

	it("a browser from a crawler IPv6 range is a crawler", () => {
		expect(kindOf({ "user-agent": CHROME_UA }, CCBOT_IPV6)).toEqual(CRAWLER);
	});

	it("an IPv4-mapped IPv6 address in a crawler range is a crawler", () => {
		expect(kindOf({ "user-agent": CHROME_UA }, `::ffff:${GPTBOT_IP}`)).toEqual(
			CRAWLER,
		);
		expect(
			kindOf({ "user-agent": CHROME_UA }, `::ffff:${CHATGPT_USER_IP}`),
		).toEqual(ACTS_FOR_USER);
	});

	it("a token in the user agent decides over the IP range", () => {
		expect(kindOf({ "user-agent": GPTBOT_UA }, CHATGPT_USER_IP)).toEqual(
			CRAWLER,
		);
		expect(kindOf({ "user-agent": CHATGPT_USER_UA }, GPTBOT_IP)).toEqual(
			ACTS_FOR_USER,
		);
		expect(
			kindOf({ "user-agent": "Diffbot-User/1.0" }, `::ffff:${GPTBOT_IP}`),
		).toEqual(ACTS_FOR_USER);
	});

	it("with no token in the user agent, a crawler range decides even for a signed request", () => {
		expect(
			kindOf(
				{ "user-agent": CHROME_UA, "signature-agent": '"https://chatgpt.com"' },
				GPTBOT_IP,
			),
		).toEqual(CRAWLER);
		expect(kindOf({ dpop: "x" }, GPTBOT_IP)).toEqual(CRAWLER);
		expect(kindOf({ dpop: "x" }, CHATGPT_USER_IP)).toEqual(ACTS_FOR_USER);
	});

	it("a garbage IP does not make a crawler", () => {
		expect(kindOf({ "user-agent": CHATGPT_USER_UA }, "4.227.36")).toEqual(
			ACTS_FOR_USER,
		);
		expect(kindOf({ "user-agent": CHATGPT_USER_UA }, "")).toEqual(
			ACTS_FOR_USER,
		);
		expect(kindOf({ "user-agent": CHROME_UA }, "4.227.36")).toEqual(
			NOT_AN_AGENT,
		);
		expect(kindOf({ "user-agent": CHROME_UA }, `${GPTBOT_IP}:443`)).toEqual(
			NOT_AN_AGENT,
		);
	});

	it("a crawler is always an agent for decide", () => {
		const inputs: Array<[Record<string, string>, string | null]> = [
			[{ "user-agent": CHATGPT_USER_UA }, null],
			[{ "user-agent": GPTBOT_UA }, null],
			[{ "user-agent": CHROME_UA }, GPTBOT_IP],
			[{ "user-agent": CHROME_UA }, CHATGPT_USER_IP],
			[{ "user-agent": CHROME_UA }, PERSON_IP],
			[{ "user-agent": CHROME_UA, authorization: "Bearer" }, null],
			[{}, CCBOT_IPV6],
			[{ "user-agent": "Diffbot/0.1" }, PERSON_IP],
		];
		expect(
			inputs.map(([headers, ip]) => decide({ headers, ip, useBundled: true })),
		).toEqual([true, true, true, true, false, false, true, true]);
		expect(
			inputs.map(([headers, ip]) =>
				isCrawler({ headers, ip, useBundled: true }),
			),
		).toEqual([false, true, true, false, false, false, true, true]);
	});

	it("every bundled crawler token is an agent token", () => {
		for (const token of agents.crawlerTokens) {
			expect(agents.tokens, token).toContain(token);
			expect(kindOf({ "user-agent": token }), token).toEqual(CRAWLER);
		}
	});
});

describe("decide and isCrawler: the user agent scan window", () => {
	const signed = (userAgent: string) =>
		kindOf({ "user-agent": userAgent, "signature-agent": '"x"' });

	it("finds a crawler token that ends at unit 1023", () => {
		expect(signed(`${"x".repeat(1017)}gptbot`)).toEqual(CRAWLER);
	});

	it("finds a crawler token that ends at unit 1024", () => {
		expect(signed(`${"x".repeat(1018)}gptbot`)).toEqual(CRAWLER);
		expect(kindOf({ "user-agent": `${"x".repeat(1018)}gptbot` })).toEqual(
			CRAWLER,
		);
	});

	it("misses a crawler token that ends at unit 1025, so the signed agent acts for a user", () => {
		expect(signed(`${"x".repeat(1019)}gptbot`)).toEqual(ACTS_FOR_USER);
	});

	it("counts UTF-16 units before lowercasing", () => {
		expect("İ".toLowerCase()).toHaveLength(2);
		expect(signed(`${"İ".repeat(1018)}GPTBot`)).toEqual(CRAWLER);
		expect(signed(`${"İ".repeat(1019)}GPTBot`)).toEqual(ACTS_FOR_USER);
	});

	it("counts an astral character as two units", () => {
		expect(kindOf({ "user-agent": `${"😀".repeat(509)}gptbot` })).toEqual(
			CRAWLER,
		);
		expect(kindOf({ "user-agent": `${"😀".repeat(510)}gptbot` })).toEqual(
			NOT_AN_AGENT,
		);
	});

	it("keeps Diffbot-User whole when it ends at unit 1024", () => {
		expect(kindOf({ "user-agent": `${"x".repeat(1011)}Diffbot-User` })).toEqual(
			ACTS_FOR_USER,
		);
		expect(kindOf({ "user-agent": `${"x".repeat(1012)}Diffbot-User` })).toEqual(
			ACTS_FOR_USER,
		);
	});

	it("sees only Diffbot when the window cuts Diffbot-User", () => {
		expect(kindOf({ "user-agent": `${"x".repeat(1013)}Diffbot-User` })).toEqual(
			CRAWLER,
		);
	});

	it("a crawler token past the window does not make an agent of a browser", () => {
		expect(kindOf({ "user-agent": `${"x".repeat(1019)}gptbot` })).toEqual(
			NOT_AN_AGENT,
		);
	});

	it("a crawler token past the window leaves the IP range to decide", () => {
		expect(
			kindOf({ "user-agent": `${"x".repeat(1019)}gptbot` }, CHATGPT_USER_IP),
		).toEqual(ACTS_FOR_USER);
		expect(
			kindOf({ "user-agent": `${"x".repeat(1019)}claude-user` }, GPTBOT_IP),
		).toEqual(CRAWLER);
	});
});

const remoteRules = (overrides: Record<string, unknown> = {}) => ({
	version: 1,
	tokens: ["zqagent", "zqcrawler", "gptbot"],
	crawlerTokens: ["zqcrawler", "zqonlycrawler"],
	ipRanges: [
		{ ipv4: ["192.0.2.0/24"], ipv6: ["2001:db8:1::/48"], crawler: false },
		{ ipv4: ["198.18.0.0/16"], ipv6: ["2001:db8:2::/48"], crawler: true },
	],
	...overrides,
});

async function freshLogic() {
	vi.resetModules();
	const logic = await import("../src/logic/decide");
	const { parseRemoteRules } = await import("../src/refresh");
	return { ...logic, parseRemoteRules };
}

async function swapped(overrides: Record<string, unknown> = {}) {
	const logic = await freshLogic();
	const rules = logic.parseRemoteRules(remoteRules(overrides));
	expect(rules).not.toBeNull();
	if (rules) {
		logic.applyRules(rules);
	}
	const kind = (
		headers: Record<string, string>,
		ip: string | null = null,
		useBundled = false,
	): Kind => {
		const input = { headers, ip, useBundled };
		return { agent: logic.decide(input), crawler: logic.isCrawler(input) };
	};
	return { ...logic, kind };
}

describe("parseRemoteRules: crawler fields", () => {
	it("lowercases the crawler tokens like the tokens", async () => {
		const { parseRemoteRules } = await freshLogic();
		expect(
			parseRemoteRules(
				remoteRules({
					tokens: ["ZqAgent"],
					crawlerTokens: ["ZQCrawler", "zqLow"],
				}),
			),
		).toEqual({
			tokens: ["zqagent"],
			crawlerTokens: ["zqcrawler", "zqlow"],
			ipRanges: [
				{ ipv4: ["192.0.2.0/24"], ipv6: ["2001:db8:1::/48"], crawler: false },
				{ ipv4: ["198.18.0.0/16"], ipv6: ["2001:db8:2::/48"], crawler: true },
			],
		});
	});

	it("accepts an empty crawler token list", async () => {
		const { parseRemoteRules } = await freshLogic();
		expect(
			parseRemoteRules(remoteRules({ crawlerTokens: [] }))?.crawlerTokens,
		).toEqual([]);
	});
});

describe("decide and isCrawler: after a swap to remote rules", () => {
	it("uses the remote crawler tokens, in any case", async () => {
		const { kind } = await swapped();
		expect(kind({ "user-agent": "ZQCrawler/1.0" })).toEqual(CRAWLER);
		expect(kind({ "user-agent": "zqagent/1.0" })).toEqual(ACTS_FOR_USER);
	});

	it("a remote token missing from the crawler list acts for a user, even when the bundled list calls it a crawler", async () => {
		const { kind } = await swapped();
		expect(kind({ "user-agent": GPTBOT_UA })).toEqual(ACTS_FOR_USER);
		expect(kind({ "user-agent": GPTBOT_UA }, null, true)).toEqual(CRAWLER);
	});

	it("a crawler token missing from tokens has no effect", async () => {
		const { kind, isCrawler: remoteIsCrawler } = await swapped();
		expect(kind({ "user-agent": "zqonlycrawler/1.0" })).toEqual(NOT_AN_AGENT);
		expect(
			kind({ "user-agent": "zqonlycrawler/1.0", "signature-agent": '"x"' }),
		).toEqual(ACTS_FOR_USER);
		expect(kind({ "user-agent": "zqonlycrawler/1.0" }, "192.0.2.9")).toEqual(
			ACTS_FOR_USER,
		);
		expect(kind({ "user-agent": "zqonlycrawler/1.0" }, "198.18.4.4")).toEqual(
			CRAWLER,
		);
		expect(
			remoteIsCrawler({
				headers: { "user-agent": "zqonlycrawler/1.0" },
				ip: null,
			}),
		).toBe(false);
	});

	it("a remote token decides over the remote IP range", async () => {
		const { kind } = await swapped();
		expect(kind({ "user-agent": "zqcrawler/1" }, "192.0.2.9")).toEqual(CRAWLER);
		expect(kind({ "user-agent": "zqagent/1" }, "198.18.4.4")).toEqual(
			ACTS_FOR_USER,
		);
	});

	it("matches a crawler token in tokens whatever the case of either list", async () => {
		const { kind } = await swapped({
			tokens: ["ZQCRAWLER"],
			crawlerTokens: ["zqCrawler"],
		});
		expect(kind({ "user-agent": "zqcrawler/1" })).toEqual(CRAWLER);
		expect(kind({ "user-agent": "ZqCrawler/1" })).toEqual(CRAWLER);
	});

	it("a longer crawler token that holds a user token makes a crawler", async () => {
		const { kind } = await swapped({
			tokens: ["zqfetch", "zqfetchbot"],
			crawlerTokens: ["zqfetchbot"],
		});
		expect(kind({ "user-agent": "zqfetchbot/1" })).toEqual(CRAWLER);
		expect(kind({ "user-agent": "zqfetch/1" })).toEqual(ACTS_FOR_USER);
		expect(kind({ "user-agent": "zqfetch/1 zqfetchbot/1" })).toEqual(CRAWLER);
		expect(kind({ "user-agent": "zqfetchbot/1 zqfetch/1" })).toEqual(CRAWLER);
	});

	it("a longer user token that holds a crawler token acts for a user", async () => {
		const { kind } = await swapped({
			tokens: ["zqscan", "zqscan-user"],
			crawlerTokens: ["zqscan"],
		});
		expect(kind({ "user-agent": "zqscan-user/1" })).toEqual(ACTS_FOR_USER);
		expect(kind({ "user-agent": "zqscan/1" })).toEqual(CRAWLER);
		expect(kind({ "user-agent": "zqscan-user/1 zqscan/1" })).toEqual(
			ACTS_FOR_USER,
		);
		expect(kind({ "user-agent": "zqscan/1 zqscan-user/1" })).toEqual(
			ACTS_FOR_USER,
		);
	});

	it("a crawler token wins a tie of equal length, in either order", async () => {
		const { kind } = await swapped({
			tokens: ["zqaaaa", "zqbbbb"],
			crawlerTokens: ["zqbbbb"],
		});
		expect(kind({ "user-agent": "zqaaaa/1 zqbbbb/1" })).toEqual(CRAWLER);
		expect(kind({ "user-agent": "zqbbbb/1 zqaaaa/1" })).toEqual(CRAWLER);
		expect(kind({ "user-agent": "zqaaaa/1" })).toEqual(ACTS_FOR_USER);
	});

	it("a crawler token wins a tie against several user tokens of equal length", async () => {
		const { kind } = await swapped({
			tokens: ["zqaaaa", "zqbbbb", "zqcccc"],
			crawlerTokens: ["zqbbbb"],
		});
		expect(kind({ "user-agent": "zqaaaa zqbbbb zqcccc" })).toEqual(CRAWLER);
		expect(kind({ "user-agent": "zqcccc zqaaaa zqbbbb" })).toEqual(CRAWLER);
		expect(kind({ "user-agent": "zqbbbb zqcccc zqaaaa" })).toEqual(CRAWLER);
	});

	it("a range marked crawler makes a crawler, a range marked false makes a user agent", async () => {
		const { kind } = await swapped();
		const browser = { "user-agent": CHROME_UA };
		expect(kind(browser, "198.18.4.4")).toEqual(CRAWLER);
		expect(kind(browser, "198.18.0.0")).toEqual(CRAWLER);
		expect(kind(browser, "198.18.255.255")).toEqual(CRAWLER);
		expect(kind(browser, "2001:db8:2::9")).toEqual(CRAWLER);
		expect(kind(browser, "::ffff:198.18.4.4")).toEqual(CRAWLER);
		expect(kind(browser, "192.0.2.9")).toEqual(ACTS_FOR_USER);
		expect(kind(browser, "2001:db8:1::9")).toEqual(ACTS_FOR_USER);
		expect(kind(browser, "::ffff:192.0.2.9")).toEqual(ACTS_FOR_USER);
		expect(kind(browser, "198.19.0.0")).toEqual(NOT_AN_AGENT);
		expect(kind(browser, "198.17.255.255")).toEqual(NOT_AN_AGENT);
		expect(kind(browser, GPTBOT_IP)).toEqual(NOT_AN_AGENT);
	});

	it("an IP in both a crawler range and a user range is a crawler, whatever the order of the ranges", async () => {
		const overlap = [
			{ ipv4: ["192.0.2.0/24"], ipv6: [], crawler: false },
			{ ipv4: ["192.0.2.128/25"], ipv6: [], crawler: true },
		];
		const first = await swapped({ ipRanges: overlap });
		expect(first.kind({ "user-agent": CHROME_UA }, "192.0.2.200")).toEqual(
			CRAWLER,
		);
		expect(first.kind({ "user-agent": CHROME_UA }, "192.0.2.100")).toEqual(
			ACTS_FOR_USER,
		);
		const second = await swapped({ ipRanges: [...overlap].reverse() });
		expect(second.kind({ "user-agent": CHROME_UA }, "192.0.2.200")).toEqual(
			CRAWLER,
		);
		expect(second.kind({ "user-agent": CHROME_UA }, "192.0.2.100")).toEqual(
			ACTS_FOR_USER,
		);
	});

	it("the bundled lists ignore the remote crawler ranges and tokens", async () => {
		const { kind } = await swapped();
		expect(kind({ "user-agent": CHROME_UA }, "198.18.4.4", true)).toEqual(
			NOT_AN_AGENT,
		);
		expect(
			kind({ "user-agent": "zqcrawler/1", dpop: "x" }, null, true),
		).toEqual(ACTS_FOR_USER);
		expect(kind({ "user-agent": CHROME_UA }, GPTBOT_IP, true)).toEqual(CRAWLER);
		expect(kind({ "user-agent": CHROME_UA }, CHATGPT_USER_IP, true)).toEqual(
			ACTS_FOR_USER,
		);
	});

	it("the remote lists replace the bundled ones when useBundled is off", async () => {
		const { kind } = await swapped();
		expect(kind({ "user-agent": "ZQCRAWLER" })).toEqual(CRAWLER);
		expect(kind({ "user-agent": "ZQCRAWLER" }, null, true)).toEqual(
			NOT_AN_AGENT,
		);
		expect(kind({ "user-agent": "GPTBot" })).toEqual(ACTS_FOR_USER);
		expect(kind({ "user-agent": "GPTBot" }, null, true)).toEqual(CRAWLER);
		expect(kind({ "user-agent": CHROME_UA }, GPTBOT_IP)).toEqual(NOT_AN_AGENT);
		expect(kind({ "user-agent": CHROME_UA }, CHATGPT_USER_IP)).toEqual(
			NOT_AN_AGENT,
		);
		expect(kind({ "user-agent": CLAUDE_USER_UA })).toEqual(NOT_AN_AGENT);
	});

	it("a malformed crawler range throws and keeps the current rules", async () => {
		const logic = await freshLogic();
		const good = logic.parseRemoteRules(remoteRules());
		const bad = logic.parseRemoteRules(
			remoteRules({
				crawlerTokens: ["gptbot"],
				ipRanges: [{ ipv4: ["10.0.0.0/33"], ipv6: [], crawler: true }],
			}),
		);
		expect(good).not.toBeNull();
		expect(bad).not.toBeNull();
		if (good && bad) {
			logic.applyRules(good);
			expect(() => logic.applyRules(bad)).toThrow(
				/malformed range|invalid|range/i,
			);
		}
		const gptbot = { headers: { "user-agent": GPTBOT_UA }, ip: null };
		expect(logic.decide(gptbot)).toBe(true);
		expect(logic.isCrawler(gptbot)).toBe(false);
		const fromCrawlerRange = {
			headers: { "user-agent": CHROME_UA },
			ip: "198.18.1.1",
		};
		expect(logic.decide(fromCrawlerRange)).toBe(true);
		expect(logic.isCrawler(fromCrawlerRange)).toBe(true);
	});
});
