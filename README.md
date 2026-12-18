# @waniwani/relay

`@waniwani/relay` records the visits of AI agents to your website and sends them to [Waniwani](https://waniwani.ai). It runs in the middleware of your site, the code that sees each request before your pages do. For each request from an AI agent, it posts one small event to Waniwani after the response has gone out. It never changes the request or the response. A person who visits your site sends nothing, except a person who comes from a link in an AI assistant such as ChatGPT. For that visit the relay sends only the time, the page path, the user agent and the host of the assistant, so Waniwani can count the people that AI assistants send to your site.

## Install

```bash
npm install @waniwani/relay
```

## Setup

The [setup screen](https://app.waniwani.ai/agent-traffic/setup) in Waniwani gives you the code for your platform: Vercel, Cloudflare Workers or AWS CloudFront (Lambda@Edge). For ASP.NET on IIS, use the NuGet package in [dotnet](dotnet/README.md). For an organization in the EU region, use [eu.app.waniwani.ai](https://eu.app.waniwani.ai/agent-traffic/setup).

## API

### `isAgent(request)`

```ts
function isAgent(
  request: Request | CloudFrontRequest,
  options?: Pick<RelayOptions, "region" | "apiUrl" | "waitUntil" | "rules">,
): boolean;
```

Tells whether the request comes from an AI agent. It reads the headers and the client IP only, never waits on the network and never throws. It returns `true` when any of these hold:

- The `User-Agent` header contains a token from the AI bot list, for example `ChatGPT-User`, `Claude-User`, `GPTBot` or `PerplexityBot`. The list holds the AI bots in the Waniwani bot catalog and the AI bots on [bots.fyi](https://bots.fyi): crawlers that collect training data, AI search bots, fetchers that act for a user and browsing agents. Classic search indexers such as `Googlebot` and `Bingbot`, browsers, `curl` and uptime monitors are not on it.
- The request has a `Signature-Agent` header ([Web Bot Auth](https://datatracker.ietf.org/wg/webbotauth/about/)).
- The client IP sits inside an IP range that an AI vendor publishes for its bots, for example the lists of OpenAI, Anthropic, Perplexity, Mistral, Apple, Common Crawl and DuckDuckGo (DuckAssistBot).
- The request has a `DPoP` header, or its `Authorization` header uses the `DPoP` scheme.

### `isAiReferral(request)`

```ts
function isAiReferral(
  request: Request | CloudFrontRequest,
  options?: Pick<RelayOptions, "region" | "apiUrl" | "waitUntil" | "rules">,
): boolean;
```

Tells whether a person comes to the request from a link in an AI assistant. It returns `true` when the host of the `Referer` header is one of these hosts, or a subdomain of one, and `isAgent` does not match the request: `chatgpt.com`, `chat.openai.com`, `com.openai.chatgpt` (the ChatGPT Android app), `claude.ai`, `perplexity.ai`, `gemini.google.com`, `copilot.microsoft.com` and `meta.ai`. The `Referer` must be an `http`, `https` or `android-app` URL. It also returns `true` when the `utm_source` query parameter names one of these assistants, for example `utm_source=chatgpt.com`, which ChatGPT adds to its links. Like `isAgent`, it reads the headers, the URL and the client IP only, never waits on the network and never throws.

### `recordAgentVisit(request, options?)`

```ts
function recordAgentVisit(
  request: Request | CloudFrontRequest,
  options?: RelayOptions,
): Promise<void>;
```

Posts one event for the request to Waniwani after the response ([`AgentVisitRecord`](#agentvisitrecord)). For a request that `isAiReferral` matches, the event is smaller ([AI referral record](#ai-referral-record)). Needs a secret key setup, otherwise sends nothing. The function never throws, and the promise never rejects.

#### `RelayOptions`

| Option | Default | Purpose |
| --- | --- | --- |
| `region` | `"us"` | The region of your organization: `"us"` sends to `https://app.waniwani.ai`, `"eu"` to `https://eu.app.waniwani.ai` |
| `apiUrl` | The host of `region` | Another Waniwani host, for local development |
| `key` | `process.env.WANIWANI_AGENT_TRAFFIC_KEY` | The key from the setup screen, `wwt_<token>.<org key>` |
| `waitUntil` | Found by itself on Vercel, none on other platforms | Keeps the post alive after the response |
| `rules` | `"remote"` | `"remote"` loads the newest bot list from Waniwani every 12 hours, `"bundled"` uses only the list that ships in the package |
| `omit` | `[]` | Header names, and the fields `matchKey`, `userAgent` and `referer`, to leave out of every event. An event without `matchKey` still counts, but Waniwani then joins it with the chat embed's events on site, user agent and path only, which is less exact. |

#### `AgentVisitRecord`

For each matched request, `recordAgentVisit` posts one JSON record of type `AgentVisitRecord` to Waniwani platform:

| Field | Value |
| --- | --- |
| `occurredAt` | The time of the request, ISO 8601 in UTC |
| `method` | The HTTP method |
| `host` | The hostname of the request URL, without the port |
| `path` | The path with its query string |
| `userAgent`, `referer` | Copies of those two headers |
| `headers` | The request headers from the next table that the request has |
| `matchKey` | `HMAC-SHA256(org key, client IP)` as hex. Waniwani uses it to join this event with other events of the same visit. |
| `sourceEventId` | A random UUID for this request |
| `relayVersion` | The version of this library |
| `platform` | `vercel`, `cloudflare` or `cloudfront`, when the library knows the platform it runs on |
| `uses` | The relay functions this process called so far: `recordAgentVisit`, `serveAgentPage` and `handleViewerRequest`. Waniwani reads it to tell whether the code has the calls that agent pages and blocking need |
| `visitor` | `"aiReferral"` for a person who comes from a link in an AI assistant. Not there for an agent. |

The `headers` field can hold only these request headers:

| Header | What is sent |
| --- | --- |
| `user-agent`, `referer`, `accept`, `accept-language`, `from` | The value as it came |
| `signature-agent`, `signature-input`, `signature` | The value as it came (Web Bot Auth) |
| `dpop` | The value as it came |
| `sec-ch-ua`, `sec-ch-ua-platform`, `sec-ch-ua-mobile` | The value as it came |
| `authorization` | The secret never leaves. Only the scheme word goes out, for example `Bearer`. It goes out only when a credential follows it and the word is one of `Basic`, `Bearer`, `Digest`, `DPoP`, `HOBA`, `Mutual`, `Negotiate`, `NTLM`, `OAuth`, `PrivateToken`, `SCRAM-SHA-1`, `SCRAM-SHA-256`, `vapid` or `AWS4-HMAC-SHA256`. For any other value, such as a raw API key, the event has no `authorization` header. |

#### AI referral record

For a request that `isAiReferral` matches, the record has only `occurredAt`, `method`, `host`, `sourceEventId`, `relayVersion`, `platform`, `uses` and these fields:

| Field | Value |
| --- | --- |
| `path` | The path without its query string |
| `userAgent` | A copy of the header, unless `omit` names it |
| `referer` | The scheme and host of the `Referer` header only, for example `https://chatgpt.com/`. When only `utm_source` names the assistant, `https://` and the assistant host. |
| `headers` | `{}` |
| `visitor` | `"aiReferral"` |

It has no `matchKey`. When `omit` names `referer`, the relay sends nothing for such a request.

#### Platform differences

| Platform | Await the call | Post timeout |
| --- | --- | --- |
| Vercel | No | 2 s, one retry after 500 ms |
| Cloudflare Workers | No | 2 s, one retry after 500 ms |
| AWS CloudFront (Lambda@Edge) | Yes, before the handler returns. Lambda freezes the function when the handler returns, so a post event request that is not awaited is lost. | 1 s, no retry |
| Other | No, when you pass `waitUntil` | 2 s, one retry after 500 ms |

### `serveAgentPage(request, options?)`

```ts
function serveAgentPage(
  request: Request,
  options?: ServeAgentPageOptions,
): Promise<Response | null>;
function serveAgentPage(
  request: CloudFrontRequest,
  options?: ServeAgentPageOptions,
): Promise<CloudFrontResultResponse | null>;
```

`ServeAgentPageOptions` takes `region`, `apiUrl` and `key` from `RelayOptions`.

Serves the agent page of a request: a text-first copy of the page that Waniwani renders and stores. Call it for every request, not only for AI agents. A request that `isAgent` does not match and that does not prefer Markdown returns `null` at once, with no network call, so people never wait on it. Requests to `/.well-known/search` and to the public files (`/.well-known/poppy.json`, `/.well-known/ai-catalog.json`, `/.well-known/mcp.json` and `/.well-known/mcp/server-card.json`) are the exception, since any client can search and any client can read those files. This check uses the AI bot list that `isAgent` loaded, and does not start a load of its own. `handleViewerRequest` makes the same check on CloudFront. It returns the page when all of these hold, and `null` otherwise, so your middleware passes the request on to your site:

- A key is set.
- The method is `GET` or `HEAD`, or the request is a `QUERY` to `/.well-known/search` (see below).
- The request has no `x-waniwani-render` header. Waniwani sends that header when it renders your page.
- Agent pages are on in Waniwani for the hostname of the request, and its path is in the list of agent page paths. An entry is an exact path such as `/pricing`, or a folder such as `/products/*`, which covers `/products` and every path under it. `*` covers every path.
- `isAgent` matches the request and it is not a crawler, or the client prefers Markdown (see below). An AI agent that acts for a user can have a `User-Agent` such as `ChatGPT-User` or `Claude-User`, sign its requests with Web Bot Auth, or come from the IP ranges of an agent such as ChatGPT-User. A crawler, such as `GPTBot`, `ClaudeBot` or `PerplexityBot`, indexes pages or collects training data. Its `User-Agent` or its IP range is on the crawler list in the AI bot list. A crawler that asks for HTML gets your site as usual. `/.well-known/search` and the public files skip this check: any client gets the answer. The relay asks Waniwani for Markdown, or for JSON on the three catalog files.
- Waniwani sends the stored page in time. The rules and the deadlines come from your Waniwani settings.

You can block AI agents per site in Waniwani. When the `User-Agent` of a `GET` or `HEAD` request from an AI agent, of a request from a client that prefers Markdown, or of a request to `/.well-known/search` or a public file, contains a blocked token, the function answers `403` with the text body `Forbidden`. That check runs before the agent page checks and before the `x-waniwani-render` check, so it works with agent pages off. The response carries `x-waniwani-blocked: 1`, `cache-control: private, no-store` and `vary: user-agent`.

An agent that acts for a user gets the page as Markdown when its `Accept` header lists `text/markdown` with a `q` above 0. It gets the page as HTML in all other cases, including when it sends `*/*` or no `Accept` header.

Any other client, a person's browser or a script, gets the Markdown page only when it prefers Markdown: its `Accept` header lists `text/markdown` with a `q` above 0, and that `q` is not lower than the `q` of the most specific range that covers `text/html` (`text/html`, then `text/*`, then `*/*`). So `Accept: text/markdown` and `Accept: text/markdown, text/html;q=0.9` get Markdown, and `Accept: text/html, text/markdown;q=0.5` does not. A browser never lists `text/markdown`, so it gets your site on every path except `/.well-known/search` and the public files. Such a client never gets the HTML agent page.

The page response carries the stored content type, `x-waniwani-agent-page: hit`, `cache-control: private, no-store` and `vary: user-agent, accept`. A `HEAD` request gets the same headers with no body.

The relay asks Waniwani for the page with the query string of the request, so `/llms.txt?goal=pricing` and `/.well-known/search?q=...` reach Waniwani as they came. It sends the `User-Agent` of the request in an `x-waniwani-agent` header. A page must come back as `text/*`. The JSON agent files (`/.well-known/ai-catalog.json`, `/openapi.json`, `/.well-known/mcp.json` and `/.well-known/mcp/server-card.json`) can also come back as `application/json`.

`/.well-known/poppy.json` tells personal agents how to talk to your company (Personal Agent Protocol). Personal agents such as Muse can open it in a browser that looks the same as a person's, so the relay gives it to every client. When Waniwani has no `poppy.json` for your site, your site answers. On a new server instance, the first request can wait up to 2 seconds for your Waniwani settings and 3 seconds for the file.

`/.well-known/ai-catalog.json`, `/.well-known/mcp.json` and `/.well-known/mcp/server-card.json` describe your agent and MCP server. Catalog crawlers and search engines read them, and most of these clients are on no AI bot list, so the relay gives these files to every client too, with the same waits as `poppy.json`. When Waniwani has no such file for your site, for example because your site serves its own, your site answers.

`/.well-known/search` is the site search for agents, on when search is on in Waniwani for your site. It takes `GET /.well-known/search?q=...`, and an HTTP `QUERY` request with the question in the body: the raw question with `Content-Type: text/plain`, or `{"q":"..."}` with `Content-Type: application/json`. The relay forwards a `QUERY` body of up to 16 KB to Waniwani as a `QUERY` with the same content type, and reads it from a copy of the request, so your origin still gets the body when the relay returns `null`. An empty or larger body, and a `POST` to any path, go to your origin. Waniwani searches your site before it answers, so the relay waits up to 3 seconds for that answer, or the `askMs` deadline from your settings. Pages keep their shorter deadline. When Waniwani limits the searches of your site, the client gets the `429` with its `Retry-After` header. Any other answer that is not a `200` gives `null`, for search and for pages. The settings load on the first call, with a 300 ms limit, and stay in memory for 60 seconds. After that the relay keeps serving the cached settings while it loads new ones in the background. The function never throws, and the promise never rejects.

On Vercel, in `middleware.ts`:

```ts
import { isAgent, isAiReferral, recordAgentVisit, serveAgentPage } from "@waniwani/relay";
import { NextResponse, type NextRequest } from "next/server";

export async function middleware(request: NextRequest) {
  if (isAgent(request) || isAiReferral(request)) {
    recordAgentVisit(request);
  }
  return (await serveAgentPage(request)) ?? NextResponse.next();
}
```

`serveAgentPage` is outside the `isAgent` check, so a client that is not on the AI bot list and asks for Markdown gets the Markdown page. `recordAgentVisit` stays inside it, so a person's visit sends nothing, except a visit from a link in an AI assistant.

In a Cloudflare Worker, pass the key and fall back to your origin:

```ts
return (await serveAgentPage(request, { key: env.WANIWANI_AGENT_TRAFFIC_KEY })) ?? fetch(request);
```

### `handleViewerRequest(request, options?)` and CloudFront

```ts
function handleViewerRequest(
  request: CloudFrontRequest,
  options?: ServeAgentPageOptions,
): Promise<CloudFrontResultResponse | null>;
```

CloudFront needs two Lambda@Edge functions, one on each of two events. On Vercel and Cloudflare one function sends the agent page. On CloudFront that is not possible, because of a Lambda@Edge limit on the body of a response that the function makes itself:

| Event | Body limit |
| --- | --- |
| Viewer request | 40 KB |
| Origin request | 1 MB |

Most agent pages are larger than 40 KB, so the page must come from origin request. But origin request runs only on a cache miss. When people already opened `/pricing`, CloudFront has that page in its cache, and an agent request for `/pricing` gets the cached copy without a call to origin request. The viewer-request function therefore changes the path of an agent request, so that the request has a different cache key and is always a cache miss.

The mark goes in the path because the path is the only part of the request that is in the cache key with every cache policy. A header or the query string is in the cache key only when the cache policy of your behavior includes it, and the managed `CachingOptimized` policy includes neither. The mark also carries the hostname of the site, because at origin request CloudFront usually replaces the `Host` header with the domain of your origin.

The two events do these jobs:

- **Viewer request** runs on every request, before the CloudFront cache. `handleViewerRequest` decides what to do with the request:
  - When the site blocks this `User-Agent`, it answers `403`. CloudFront does not cache a response from this event, so a change to your block list applies to the next request.
  - When an AI agent that acts for a user, or any client that prefers Markdown, asks for a path that has an agent page, it marks the request. To mark it, it adds `/__waniwani-agent/<format>;<query>;<user agent>/<host>` in front of the path in `request.uri`, with the query string and the `User-Agent` URI-encoded. The format is `markdown` or `html`, from the `Accept` header, with the rules of `serveAgentPage`. On CloudFront, `request.uri` is the path only, with no host and no query string. For `https://example.com/pricing?a=1` from `ChatGPT-User/1.0` that asks for HTML, `request.uri` changes from `/pricing` to `/__waniwani-agent/html;a%3D1;ChatGPT-User%2F1.0/example.com/pricing`, and `request.querystring` stays as it is. The query is in the mark because origin request gets the query string only when your cache policy or origin request policy forwards it, and with it each query string gets its own cache key. The user agent is in the mark because at origin request CloudFront replaces the `User-Agent` header with `Amazon CloudFront`, unless a policy forwards it.
  - In all other cases it returns `null`, and the request continues with no change.
- **Origin request** runs only on a cache miss, which is when CloudFront has no stored response for the request. The agent page has `cache-control: private, no-store`, so CloudFront never stores it, and a marked request is always a cache miss. `serveAgentPage` sends the agent page for a marked request. It removes the mark first. So when it cannot send the page, `?? request` sends the original path to your origin.

A client cannot mark its own request. The viewer handler removes a `/__waniwani-agent/` prefix that arrives from the client. Neither function throws.

Viewer-request handler:

```ts
const request = event.Records[0].cf.request;
const visit =
  isAgent(request) || isAiReferral(request) ? recordAgentVisit(request, { key }) : null;
const answer = await handleViewerRequest(request, { key });
await visit;
return answer ?? request;
```

`recordAgentVisit` reads the path when you call it, so the record keeps the original path although `handleViewerRequest` can mark it. Start the record before `handleViewerRequest` and await it after: the record then reports both calls in `uses`.

Origin-request handler:

```ts
const request = event.Records[0].cf.request;
return (await serveAgentPage(request, { key })) ?? request;
```

CloudFront answers a `QUERY` request with 403 before Lambda@Edge runs, also when the behavior allows all methods (tested on 3 Dec 2026). On CloudFront, an agent searches your site with `GET /.well-known/search?q=...`.

Only requests that will get an agent page are marked, so crawlers and people share the normal cache entry, and each listed path gets one extra entry. Lambda@Edge has no environment variables, so pass `key`. People never wait on the site rules: the viewer handler loads them only for an AI agent, a request that prefers Markdown, or a request to `/.well-known/search` or a public file. A page too large for the 1 MB limit of Lambda@Edge falls through to your origin, and the body goes out as UTF-8 text.

## Dependencies

The package has no runtime dependencies. The IP range check uses `BlockList` from `node:net`.

## Development

```bash
bun install
bun run build   # typecheck, lint and dist/index.js
bun run test    # unit tests (run the build first, one test imports dist)
bun run rules   # writes the two src/logic/*.generated.json files from the app rules file
```

`bun run rules` reads `https://app.waniwani.ai/api/v2/agent-traffic/rules`, or the URL in `RULES_URL`, and writes `src/logic/agents.generated.json` and `src/logic/ip-ranges.generated.json`, the fallback list that ships in the package. Never edit them by hand. `npm version` runs it before every release and commits the two files with the new version. When the rules route does not answer, the release stops before the version changes.

## License

[Apache 2.0](LICENSE)
