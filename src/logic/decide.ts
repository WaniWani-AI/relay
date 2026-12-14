import { BlockList } from "node:net";
import agents from "./agents.generated.json";
import ranges from "./ip-ranges.generated.json";

export type DecideInput = {
	headers: Record<string, string>;
	ip: string | null;
	useBundled?: boolean;
};

export type MatchRules = {
	tokens: string[];
	crawlerTokens: string[];
	ipRanges: Array<{ ipv4: string[]; ipv6: string[]; crawler: boolean }>;
};

export type AgentKind = "crawler" | "actsForUser";

const MAX_SCANNED_USER_AGENT = 1024;
const PREFIX = 3;

type TokenIndex = Map<string, string[]>;

type CompiledRules = {
	tokens: TokenIndex;
	crawlerTokens: Set<string>;
	agentRanges: BlockList;
	crawlerRanges: BlockList;
};

function indexTokens(tokens: string[]): TokenIndex {
	const index: TokenIndex = new Map();
	for (const token of tokens) {
		const key = token.slice(0, PREFIX);
		const list = index.get(key);
		if (list) {
			list.push(token);
		} else {
			index.set(key, [token]);
		}
	}
	return index;
}

function compile(rules: MatchRules): CompiledRules {
	const agentRanges = new BlockList();
	const crawlerRanges = new BlockList();
	const addRanges = (
		list: BlockList,
		cidrs: string[],
		type: "ipv4" | "ipv6",
	) => {
		for (const cidr of cidrs) {
			const [address = "", prefix, extra] = cidr.split("/");
			if (!prefix || extra !== undefined) {
				throw new Error(`malformed range ${cidr}`);
			}
			list.addSubnet(address, Number(prefix), type);
		}
	};
	for (const source of rules.ipRanges) {
		for (const list of source.crawler
			? [agentRanges, crawlerRanges]
			: [agentRanges]) {
			addRanges(list, source.ipv4, "ipv4");
			addRanges(list, source.ipv6, "ipv6");
		}
	}

	return {
		tokens: indexTokens(rules.tokens),
		crawlerTokens: new Set(rules.crawlerTokens),
		agentRanges,
		crawlerRanges,
	};
}

const bundled = compile({
	tokens: agents.tokens,
	crawlerTokens: agents.crawlerTokens,
	ipRanges: ranges.sources,
});
let remote: CompiledRules | null = null;

/** Sets the remote match rules. Throws, and keeps the current ones, when a range is malformed. */
export function applyRules(rules: MatchRules): void {
	remote = compile(rules);
}

const pick = (useBundled: boolean): CompiledRules =>
	useBundled ? bundled : (remote ?? bundled);

const ipType = (ip: string): "ipv4" | "ipv6" =>
	ip.includes(":") ? "ipv6" : "ipv4";

export const isAgentIp = (ip: string, useBundled = false): boolean =>
	pick(useBundled).agentRanges.check(ip, ipType(ip));

export const isCrawlerIp = (ip: string, useBundled = false): boolean =>
	pick(useBundled).crawlerRanges.check(ip, ipType(ip));

function scanTokens(
	rules: CompiledRules,
	userAgent: string,
	longest: boolean,
): string | null {
	const text = userAgent.slice(0, MAX_SCANNED_USER_AGENT).toLowerCase();
	let found: string | null = null;
	for (let i = 0; i + PREFIX <= text.length; i++) {
		const candidates = rules.tokens.get(text.slice(i, i + PREFIX));
		if (candidates) {
			for (const token of candidates) {
				if (
					text.startsWith(token, i) &&
					(found === null ||
						token.length > found.length ||
						(token.length === found.length && rules.crawlerTokens.has(token)))
				) {
					if (!longest) {
						return token;
					}
					found = token;
				}
			}
		}
	}
	return found;
}

export const hasAgentToken = (userAgent: string, useBundled = false): boolean =>
	scanTokens(pick(useBundled), userAgent, false) !== null;

/** True when the longest token in the user agent is a crawler token, so `Diffbot-User` is not the crawler `Diffbot`. A crawler token wins a tie. */
export function hasCrawlerToken(
	userAgent: string,
	useBundled = false,
): boolean {
	const rules = pick(useBundled);
	const token = scanTokens(rules, userAgent, true);
	return token !== null && rules.crawlerTokens.has(token);
}

/** `"crawler"` for an AI agent that indexes pages or collects training data, `"actsForUser"` for any other AI agent, and null for a request that does not come from an AI agent. The longest token in the user agent decides, and a crawler token wins a tie. With no token, a crawler IP range decides. */
export function detectAgent({
	headers,
	ip,
	useBundled = false,
}: DecideInput): AgentKind | null {
	const userAgent = headers["user-agent"];
	const agent =
		(userAgent !== undefined && hasAgentToken(userAgent, useBundled)) ||
		headers["signature-agent"] !== undefined ||
		headers.dpop !== undefined ||
		headers.authorization?.toLowerCase() === "dpop" ||
		(ip !== null && isAgentIp(ip, useBundled));
	if (!agent) {
		return null;
	}
	const rules = pick(useBundled);
	const token =
		userAgent === undefined ? null : scanTokens(rules, userAgent, true);
	const crawler =
		token === null
			? ip !== null && isCrawlerIp(ip, useBundled)
			: rules.crawlerTokens.has(token);
	return crawler ? "crawler" : "actsForUser";
}

export const decide = (input: DecideInput): boolean =>
	detectAgent(input) !== null;
