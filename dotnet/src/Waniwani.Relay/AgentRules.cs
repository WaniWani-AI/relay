using System;
using System.Collections.Generic;
using System.IO;

namespace Waniwani.Relay
{
    internal enum AgentKind
    {
        None,
        Crawler,
        ActsForUser,
    }

    internal sealed class AgentRules
    {
        private const int MaxScannedUserAgent = 1024;
        private const int Prefix = 3;

        private readonly Dictionary<long, string[]> _tokensByPrefix;
        private readonly HashSet<string> _crawlerTokens;
        private readonly IpRangeSet _ranges;
        private readonly IpRangeSet _crawlerRanges;

        private AgentRules(Dictionary<long, string[]> tokensByPrefix, HashSet<string> crawlerTokens, IpRangeSet ranges, IpRangeSet crawlerRanges)
        {
            _tokensByPrefix = tokensByPrefix;
            _crawlerTokens = crawlerTokens;
            _ranges = ranges;
            _crawlerRanges = crawlerRanges;
        }

        public static AgentRules Compile(IReadOnlyList<string> tokens, IReadOnlyList<string> crawlerTokens, IReadOnlyList<RangeSource> ranges)
        {
            var v4 = new List<string>();
            var v6 = new List<string>();
            var crawlerV4 = new List<string>();
            var crawlerV6 = new List<string>();
            foreach (var source in ranges)
            {
                v4.AddRange(source.V4);
                v6.AddRange(source.V6);
                if (source.Crawler)
                {
                    crawlerV4.AddRange(source.V4);
                    crawlerV6.AddRange(source.V6);
                }
            }
            return new AgentRules(IndexTokens(tokens), new HashSet<string>(crawlerTokens, StringComparer.Ordinal), IpRangeSet.Build(v4, v6), IpRangeSet.Build(crawlerV4, crawlerV6));
        }

        private static Dictionary<long, string[]> IndexTokens(IReadOnlyList<string> tokens)
        {
            var grouped = new Dictionary<long, List<string>>();
            foreach (var token in tokens)
            {
                if (token.Length < Prefix)
                {
                    continue;
                }
                var key = PrefixKey(token, 0);
                if (!grouped.TryGetValue(key, out var list))
                {
                    list = new List<string>();
                    grouped[key] = list;
                }
                list.Add(token);
            }
            var byPrefix = new Dictionary<long, string[]>();
            foreach (var pair in grouped)
            {
                byPrefix[pair.Key] = pair.Value.ToArray();
            }
            return byPrefix;
        }

        public static AgentRules LoadBundled()
        {
            var agents = ReadResource("Waniwani.Relay.agents.json");
            var tokens = new List<string>();
            foreach (var token in agents.Get("tokens")?.Items ?? new List<JsonValue>())
            {
                tokens.Add(token.String);
            }
            var crawlerTokens = new List<string>();
            foreach (var token in agents.Get("crawlerTokens")?.Items ?? new List<JsonValue>())
            {
                crawlerTokens.Add(token.String);
            }
            var ranges = new List<RangeSource>();
            foreach (var source in ReadResource("Waniwani.Relay.ip-ranges.json").Get("sources")?.Items ?? new List<JsonValue>())
            {
                Json.TryStringArray(source, "ipv4", out var v4);
                Json.TryStringArray(source, "ipv6", out var v6);
                ranges.Add(new RangeSource(v4, v6, source.Get("crawler")?.Kind == JsonKind.True));
            }
            return Compile(tokens, crawlerTokens, ranges);
        }

        private static JsonValue ReadResource(string name)
        {
            using (var stream = typeof(AgentRules).Assembly.GetManifestResourceStream(name) ?? throw new InvalidOperationException("missing " + name))
            using (var reader = new StreamReader(stream))
            {
                return JsonValue.Parse(reader.ReadToEnd());
            }
        }

        /// <summary>The match rules in the <c>data</c> of the agent rules answer, or null when it does not have the expected form. Throws when a range is malformed.</summary>
        public static AgentRules? ParseRemote(JsonValue data)
        {
            if (data.Kind != JsonKind.Object || !Json.IsNumber(data, "version", 1))
            {
                return null;
            }
            var ipRanges = data.Get("ipRanges");
            if (!Json.TryStringArray(data, "tokens", out var tokens) || !Json.TryStringArray(data, "crawlerTokens", out var crawlerTokens) || ipRanges == null || ipRanges.Kind != JsonKind.Array)
            {
                return null;
            }
            var ranges = new List<RangeSource>();
            foreach (var range in ipRanges.Items)
            {
                var crawler = range.Kind == JsonKind.Object ? range.Get("crawler") : null;
                if (range.Kind != JsonKind.Object || !Json.TryStringArray(range, "ipv4", out var v4) || !Json.TryStringArray(range, "ipv6", out var v6) || crawler == null || !crawler.IsBoolean)
                {
                    return null;
                }
                ranges.Add(new RangeSource(v4, v6, crawler.Kind == JsonKind.True));
            }
            return Compile(Lowered(tokens), Lowered(crawlerTokens), ranges);
        }

        private static List<string> Lowered(IReadOnlyList<string> tokens)
        {
            var lowered = new List<string>(tokens.Count);
            foreach (var token in tokens)
            {
                lowered.Add(Text.ToLowerJs(token));
            }
            return lowered;
        }

        private static long PrefixKey(string text, int index)
        {
            return ((long)text[index] << 32) | ((long)text[index + 1] << 16) | text[index + 2];
        }

        public bool HasAgentToken(string userAgent)
        {
            return ScanTokens(userAgent, false) != null;
        }

        /// <summary>True when the longest token in the user agent is a crawler token, so <c>Diffbot-User</c> is not the crawler <c>Diffbot</c>. A crawler token wins a tie.</summary>
        public bool HasCrawlerToken(string userAgent)
        {
            var token = ScanTokens(userAgent, true);
            return token != null && _crawlerTokens.Contains(token);
        }

        private string? ScanTokens(string userAgent, bool longest)
        {
            var scanned = userAgent.Length > MaxScannedUserAgent ? userAgent.Substring(0, MaxScannedUserAgent) : userAgent;
            var text = Text.ToLowerJs(scanned);
            string? found = null;
            for (var i = 0; i + Prefix <= text.Length; i++)
            {
                if (_tokensByPrefix.TryGetValue(PrefixKey(text, i), out var candidates))
                {
                    foreach (var token in candidates)
                    {
                        if (i + token.Length <= text.Length && string.CompareOrdinal(text, i, token, 0, token.Length) == 0 && (found == null || token.Length > found.Length || (token.Length == found.Length && _crawlerTokens.Contains(token))))
                        {
                            if (!longest)
                            {
                                return token;
                            }
                            found = token;
                        }
                    }
                }
            }
            return found;
        }

        public bool IsAgentIp(string ip)
        {
            return _ranges.Contains(ip);
        }

        public bool IsCrawlerIp(string ip)
        {
            return _crawlerRanges.Contains(ip);
        }

        public bool Decide(IReadOnlyDictionary<string, string> cappedHeaders, string? ip)
        {
            return Detect(cappedHeaders, ip) != AgentKind.None;
        }

        /// <summary><see cref="AgentKind.Crawler"/> for an AI agent that indexes pages or collects training data, <see cref="AgentKind.ActsForUser"/> for any other AI agent, and <see cref="AgentKind.None"/> for a request that does not come from an AI agent. The longest token in the user agent decides, and a crawler token wins a tie. With no token, a crawler IP range decides.</summary>
        public AgentKind Detect(IReadOnlyDictionary<string, string> cappedHeaders, string? ip)
        {
            var hasUserAgent = cappedHeaders.TryGetValue("user-agent", out var userAgent);
            var agent = (hasUserAgent && HasAgentToken(userAgent))
                || cappedHeaders.ContainsKey("signature-agent")
                || cappedHeaders.ContainsKey("dpop")
                || (cappedHeaders.TryGetValue("authorization", out var authorization) && string.Equals(Text.ToLowerJs(authorization), "dpop", StringComparison.Ordinal))
                || (ip != null && IsAgentIp(ip));
            if (!agent)
            {
                return AgentKind.None;
            }
            var token = hasUserAgent ? ScanTokens(userAgent, true) : null;
            var crawler = token == null ? ip != null && IsCrawlerIp(ip) : _crawlerTokens.Contains(token);
            return crawler ? AgentKind.Crawler : AgentKind.ActsForUser;
        }
    }

    internal sealed class RangeSource
    {
        public RangeSource(IReadOnlyList<string> v4, IReadOnlyList<string> v6, bool crawler)
        {
            V4 = v4;
            V6 = v6;
            Crawler = crawler;
        }

        public IReadOnlyList<string> V4 { get; }
        public IReadOnlyList<string> V6 { get; }
        public bool Crawler { get; }
    }

    internal static class Text
    {
        public static string ToLowerJs(string value)
        {
            return value.ToLowerInvariant();
        }

        public static string TrimJs(string value)
        {
            return value.Trim(WhiteSpace);
        }

        private static readonly char[] WhiteSpace =
        {
            (char)0x0009, (char)0x000A, (char)0x000B, (char)0x000C, (char)0x000D, (char)0x0020, (char)0x00A0, (char)0x1680, (char)0x2000, (char)0x2001, (char)0x2002, (char)0x2003, (char)0x2004, (char)0x2005, (char)0x2006, (char)0x2007, (char)0x2008, (char)0x2009, (char)0x200A, (char)0x2028, (char)0x2029, (char)0x202F, (char)0x205F, (char)0x3000, (char)0xFEFF,
        };
    }
}
