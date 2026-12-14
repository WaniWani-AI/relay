import { describe, expect, it, vi } from "vitest";
import { decide } from "../src/logic";
import agents from "../src/logic/agents.generated.json";
import { detectAgent, hasCrawlerToken, isAgentIp } from "../src/logic/decide";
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

const kindOf = (
	headers: Record<string, string>,
	ip: string | null = null,
	useBundled = true,
) => detectAgent({ headers, ip, useBundled });

describe("detectAgent: the bundled lists", () => {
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
		expect(kindOf({ "user-agent": userAgent })).toBe("actsForUser");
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
		expect(kindOf({ "user-agent": userAgent })).toBe("crawler");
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
			expect(kindOf({ "user-agent": userAgent })).toBe("actsForUser");
		},
	);

	it.each([
		["Diffbot", "Mozilla/5.0 (compatible; Diffbot/0.1)"],
		["AI2Bot", "Mozilla/5.0 (compatible; AI2Bot/1.0)"],
		["AI2Bot-Dolma, a longer crawler token", "AI2Bot-Dolma/1.0"],
	])("%s, the crawler token alone, is a crawler", (_name, userAgent) => {
		expect(kindOf({ "user-agent": userAgent })).toBe("crawler");
	});

	it.each<[string, string, string]>([
		[
			"ChatGPT-User beside GPTBot",
			"ChatGPT-User/1.0 GPTBot/1.2",
			"actsForUser",
		],
		[
			"GPTBot before ChatGPT-User",
			"GPTBot/1.2 ChatGPT-User/1.0",
			"actsForUser",
		],
		[
			"Claude-User beside ClaudeBot",
			"ClaudeBot/1.0 Claude-User/1.0",
			"actsForUser",
		],
		[
			"OAI-SearchBot, longer than Claude-User",
			"Claude-User/1.0 OAI-SearchBot/1.0",
			"crawler",
		],
	])("the longest of two tokens decides: %s", (_name, userAgent, expected) => {
		expect(kindOf({ "user-agent": userAgent })).toBe(expected);
	});

	it("hasCrawlerToken is true only when the longest token is a crawler token", () => {
		expect(hasCrawlerToken("Diffbot/0.1", true)).toBe(true);
		expect(hasCrawlerToken("Diffbot-User/1.0", true)).toBe(false);
		expect(hasCrawlerToken("AI2Bot-DeepResearchEval", true)).toBe(false);
		expect(hasCrawlerToken("ChatGPT-User GPTBot", true)).toBe(false);
		expect(hasCrawlerToken("Claude-User OAI-SearchBot", true)).toBe(true);
		expect(hasCrawlerToken(CHROME_UA, true)).toBe(false);
		expect(hasCrawlerToken("", true)).toBe(false);
	});

	it("gives null to a browser with no agent signal, from a person's IP", () => {
		expect(kindOf({ "user-agent": CHROME_UA }, PERSON_IP)).toBeNull();
		expect(kindOf({})).toBeNull();
	});

	it.each([
		[
			"a signature-agent header",
			{ "signature-agent": '"https://chatgpt.com"' },
		],
		["a dpop header", { dpop: "eyJhbGciOi" }],
		["the DPoP authorization scheme", { authorization: "DPoP" }],
	])("a browser user agent with %s acts for a user", (_name, extra) => {
		expect(kindOf({ "user-agent": CHROME_UA, ...extra })).toBe("actsForUser");
	});

	it("a crawler user agent that signs its request stays a crawler", () => {
		expect(
			kindOf({
				"user-agent": CLAUDEBOT_UA,
				"signature-agent": '"https://claude.ai"',
			}),
		).toBe("crawler");
		expect(kindOf({ "user-agent": GPTBOT_UA, dpop: "x" })).toBe("crawler");
	});

	it("a browser from a ChatGPT-User range acts for a user", () => {
		expect(kindOf({ "user-agent": CHROME_UA }, CHATGPT_USER_IP)).toBe(
			"actsForUser",
		);
		expect(kindOf({}, CHATGPT_USER_IP)).toBe("actsForUser");
	});

	it("a browser from a GPTBot range is a crawler", () => {
		expect(kindOf({ "user-agent": CHROME_UA }, GPTBOT_IP)).toBe("crawler");
	});

	it("a browser from a crawler IPv6 range is a crawler", () => {
		expect(kindOf({ "user-agent": CHROME_UA }, CCBOT_IPV6)).toBe("crawler");
	});

	it("an IPv4-mapped IPv6 address in a crawler range is a crawler", () => {
		expect(kindOf({ "user-agent": CHROME_UA }, `::ffff:${GPTBOT_IP}`)).toBe(
			"crawler",
		);
		expect(
			kindOf({ "user-agent": CHROME_UA }, `::ffff:${CHATGPT_USER_IP}`),
		).toBe("actsForUser");
	});

	it("a token in the user agent decides over the IP range", () => {
		expect(kindOf({ "user-agent": GPTBOT_UA }, CHATGPT_USER_IP)).toBe(
			"crawler",
		);
		expect(kindOf({ "user-agent": CHATGPT_USER_UA }, GPTBOT_IP)).toBe(
			"actsForUser",
		);
		expect(
			kindOf({ "user-agent": "Diffbot-User/1.0" }, `::ffff:${GPTBOT_IP}`),
		).toBe("actsForUser");
	});

	it("with no token in the user agent, a crawler range decides even for a signed request", () => {
		expect(
			kindOf(
				{ "user-agent": CHROME_UA, "signature-agent": '"https://chatgpt.com"' },
				GPTBOT_IP,
			),
		).toBe("crawler");
		expect(kindOf({ dpop: "x" }, GPTBOT_IP)).toBe("crawler");
		expect(kindOf({ dpop: "x" }, CHATGPT_USER_IP)).toBe("actsForUser");
	});

	it("a garbage IP does not make a crawler", () => {
		expect(kindOf({ "user-agent": CHATGPT_USER_UA }, "4.227.36")).toBe(
			"actsForUser",
		);
		expect(kindOf({ "user-agent": CHATGPT_USER_UA }, "")).toBe("actsForUser");
	});

	it("decide is true exactly when detectAgent finds an agent", () => {
		const inputs: Array<[Record<string, string>, string | null]> = [
			[{ "user-agent": CHATGPT_USER_UA }, null],
			[{ "user-agent": GPTBOT_UA }, null],
			[{ "user-agent": CHROME_UA }, GPTBOT_IP],
			[{ "user-agent": CHROME_UA }, CHATGPT_USER_IP],
			[{ "user-agent": CHROME_UA }, PERSON_IP],
			[{ "user-agent": CHROME_UA, authorization: "Bearer" }, null],
		];
		expect(
			inputs.map(([headers, ip]) => decide({ headers, ip, useBundled: true })),
		).toEqual([true, true, true, true, false, false]);
	});
});

describe("detectAgent: the crawler token scan window", () => {
	const signed = (userAgent: string) =>
		kindOf({ "user-agent": userAgent, "signature-agent": '"x"' });

	it("finds a crawler token that ends at unit 1023", () => {
		expect(signed(`${"x".repeat(1017)}gptbot`)).toBe("crawler");
	});

	it("finds a crawler token that ends at unit 1024", () => {
		expect(signed(`${"x".repeat(1018)}gptbot`)).toBe("crawler");
	});

	it("misses a crawler token that ends at unit 1025, so the signed agent acts for a user", () => {
		expect(signed(`${"x".repeat(1019)}gptbot`)).toBe("actsForUser");
	});

	it("counts UTF-16 units before lowercasing", () => {
		expect("İ".toLowerCase()).toHaveLength(2);
		expect(signed(`${"İ".repeat(1018)}GPTBot`)).toBe("crawler");
	});

	it("keeps Diffbot-User whole when it ends at unit 1024", () => {
		expect(kindOf({ "user-agent": `${"x".repeat(1011)}Diffbot-User` })).toBe(
			"actsForUser",
		);
		expect(kindOf({ "user-agent": `${"x".repeat(1012)}Diffbot-User` })).toBe(
			"actsForUser",
		);
	});

	it("sees only Diffbot when the window cuts Diffbot-User", () => {
		expect(kindOf({ "user-agent": `${"x".repeat(1013)}Diffbot-User` })).toBe(
			"crawler",
		);
	});

	it("a crawler token past the window does not make an agent of a browser", () => {
		expect(kindOf({ "user-agent": `${"x".repeat(1019)}gptbot` })).toBeNull();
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
	) => logic.detectAgent({ headers, ip, useBundled });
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

describe("detectAgent: after a swap to remote rules", () => {
	it("uses the remote crawler tokens, in any case", async () => {
		const { kind } = await swapped();
		expect(kind({ "user-agent": "ZQCrawler/1.0" })).toBe("crawler");
		expect(kind({ "user-agent": "zqagent/1.0" })).toBe("actsForUser");
	});

	it("a remote token missing from the crawler list acts for a user, even when the bundled list calls it a crawler", async () => {
		const { kind } = await swapped();
		expect(kind({ "user-agent": GPTBOT_UA })).toBe("actsForUser");
		expect(kind({ "user-agent": GPTBOT_UA }, null, true)).toBe("crawler");
	});

	it("a crawler token missing from tokens has no effect", async () => {
		const { kind, hasCrawlerToken } = await swapped();
		expect(kind({ "user-agent": "zqonlycrawler/1.0" })).toBeNull();
		expect(
			kind({ "user-agent": "zqonlycrawler/1.0", "signature-agent": '"x"' }),
		).toBe("actsForUser");
		expect(kind({ "user-agent": "zqonlycrawler/1.0" }, "192.0.2.9")).toBe(
			"actsForUser",
		);
		expect(kind({ "user-agent": "zqonlycrawler/1.0" }, "198.18.4.4")).toBe(
			"crawler",
		);
		expect(hasCrawlerToken("zqonlycrawler/1.0")).toBe(false);
	});

	it("a remote token decides over the remote IP range", async () => {
		const { kind } = await swapped();
		expect(kind({ "user-agent": "zqcrawler/1" }, "192.0.2.9")).toBe("crawler");
		expect(kind({ "user-agent": "zqagent/1" }, "198.18.4.4")).toBe(
			"actsForUser",
		);
	});

	it("matches a crawler token in tokens whatever the case of either list", async () => {
		const { kind, hasCrawlerToken } = await swapped({
			tokens: ["ZQCRAWLER"],
			crawlerTokens: ["zqCrawler"],
		});
		expect(kind({ "user-agent": "zqcrawler/1" })).toBe("crawler");
		expect(hasCrawlerToken("ZqCrawler/1")).toBe(true);
	});

	it("a longer crawler token that holds a user token makes a crawler", async () => {
		const { kind } = await swapped({
			tokens: ["zqfetch", "zqfetchbot"],
			crawlerTokens: ["zqfetchbot"],
		});
		expect(kind({ "user-agent": "zqfetchbot/1" })).toBe("crawler");
		expect(kind({ "user-agent": "zqfetch/1" })).toBe("actsForUser");
		expect(kind({ "user-agent": "zqfetch/1 zqfetchbot/1" })).toBe("crawler");
	});

	it("a longer user token that holds a crawler token acts for a user", async () => {
		const { kind } = await swapped({
			tokens: ["zqscan", "zqscan-user"],
			crawlerTokens: ["zqscan"],
		});
		expect(kind({ "user-agent": "zqscan-user/1" })).toBe("actsForUser");
		expect(kind({ "user-agent": "zqscan/1" })).toBe("crawler");
		expect(kind({ "user-agent": "zqscan-user/1 zqscan/1" })).toBe(
			"actsForUser",
		);
	});

	it("two tokens of equal length, one a crawler, give the same answer in either order", async () => {
		const { kind } = await swapped({
			tokens: ["zqaaaa", "zqbbbb"],
			crawlerTokens: ["zqbbbb"],
		});
		expect(kind({ "user-agent": "zqaaaa/1 zqbbbb/1" })).toBe(
			kind({ "user-agent": "zqbbbb/1 zqaaaa/1" }),
		);
	});

	it("a range marked crawler makes a crawler, a range marked false makes a user agent", async () => {
		const { kind } = await swapped();
		const browser = { "user-agent": CHROME_UA };
		expect(kind(browser, "198.18.4.4")).toBe("crawler");
		expect(kind(browser, "2001:db8:2::9")).toBe("crawler");
		expect(kind(browser, "::ffff:198.18.4.4")).toBe("crawler");
		expect(kind(browser, "192.0.2.9")).toBe("actsForUser");
		expect(kind(browser, "2001:db8:1::9")).toBe("actsForUser");
		expect(kind(browser, "::ffff:192.0.2.9")).toBe("actsForUser");
		expect(kind(browser, GPTBOT_IP)).toBeNull();
	});

	it("an IP in both a crawler range and a user range is a crawler, whatever the order of the ranges", async () => {
		const overlap = [
			{ ipv4: ["192.0.2.0/24"], ipv6: [], crawler: false },
			{ ipv4: ["192.0.2.128/25"], ipv6: [], crawler: true },
		];
		const first = await swapped({ ipRanges: overlap });
		expect(first.kind({ "user-agent": CHROME_UA }, "192.0.2.200")).toBe(
			"crawler",
		);
		expect(first.kind({ "user-agent": CHROME_UA }, "192.0.2.100")).toBe(
			"actsForUser",
		);
		const second = await swapped({ ipRanges: [...overlap].reverse() });
		expect(second.kind({ "user-agent": CHROME_UA }, "192.0.2.200")).toBe(
			"crawler",
		);
		expect(second.kind({ "user-agent": CHROME_UA }, "192.0.2.100")).toBe(
			"actsForUser",
		);
	});

	it("the bundled lists ignore the remote crawler ranges and tokens", async () => {
		const { kind } = await swapped();
		expect(kind({ "user-agent": CHROME_UA }, "198.18.4.4", true)).toBeNull();
		expect(kind({ "user-agent": "zqcrawler/1", dpop: "x" }, null, true)).toBe(
			"actsForUser",
		);
		expect(kind({ "user-agent": CHROME_UA }, GPTBOT_IP, true)).toBe("crawler");
	});

	it("hasCrawlerToken and isCrawlerIp follow the swap and the bundled switch", async () => {
		const { hasCrawlerToken, isCrawlerIp } = await swapped();
		expect(hasCrawlerToken("ZQCRAWLER")).toBe(true);
		expect(hasCrawlerToken("ZQCRAWLER", true)).toBe(false);
		expect(hasCrawlerToken("GPTBot")).toBe(false);
		expect(hasCrawlerToken("GPTBot", true)).toBe(true);
		expect(isCrawlerIp("198.18.0.0")).toBe(true);
		expect(isCrawlerIp("198.18.255.255")).toBe(true);
		expect(isCrawlerIp("198.19.0.0")).toBe(false);
		expect(isCrawlerIp("198.17.255.255")).toBe(false);
		expect(isCrawlerIp("192.0.2.9")).toBe(false);
		expect(isCrawlerIp(GPTBOT_IP, true)).toBe(true);
		expect(isCrawlerIp(CHATGPT_USER_IP, true)).toBe(false);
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
		expect(
			logic.detectAgent({
				headers: { "user-agent": GPTBOT_UA },
				ip: null,
			}),
		).toBe("actsForUser");
		expect(
			logic.detectAgent({
				headers: { "user-agent": CHROME_UA },
				ip: "198.18.1.1",
			}),
		).toBe("crawler");
	});
});
