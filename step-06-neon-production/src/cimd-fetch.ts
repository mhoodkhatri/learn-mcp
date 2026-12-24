import type { CimdOptions } from "@better-auth/cimd";

type ClientMetadataResourceFetch = CimdOptions["fetchClientMetadataResource"];

// Status codes that mean "go somewhere else". 304 (Not Modified) is not one of them:
// Better Auth sends If-None-Match to re-check a cached document, and 304 means "still the same".
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

// Host names that must never be fetched, because they point back inside a network, not to an app's public site.
const BLOCKED_HOST = /^(localhost|.*\.localhost|.*\.local|.*\.internal|\[.*\])$/i;
const IPV4_LITERAL = /^\d{1,3}(\.\d{1,3}){3}$/;

/**
 * Fetches a Client ID Metadata Document: the small JSON file an AI app publishes
 * to describe itself, at the URL it uses as its client ID (ChatGPT uses
 * https://chatgpt.com/oauth/client.json). Better Auth's ready-made fetcher is for
 * Node only, so this is our Workers version.
 *
 * The client ID is chosen by whoever connects, so we treat it as untrusted:
 * HTTPS only, no IP addresses or internal host names, no redirects, and a time limit.
 * Workers fetch from Cloudflare's network, not from inside ours, which is what
 * keeps a public host name that resolves to a private address from reaching anything of ours.
 */
export const fetchClientMetadataResource: ClientMetadataResourceFetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input.toString());
  if (url.protocol !== "https:") throw new Error(`Refused to fetch client metadata over ${url.protocol}`);
  if (BLOCKED_HOST.test(url.hostname) || IPV4_LITERAL.test(url.hostname)) {
    throw new Error(`Refused to fetch client metadata from ${url.hostname}`);
  }

  // Better Auth may pass its own abort signal; we add a 5-second limit on top.
  const signal = init?.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(5000)]) : AbortSignal.timeout(5000);

  // "manual" makes fetch hand us a redirect instead of following it, so we can refuse it.
  const response = await fetch(url, { ...init, signal, redirect: "manual" });
  if (REDIRECT_STATUSES.has(response.status)) {
    throw new Error(`Refused a ${response.status} redirect from ${url.href}: a client metadata document must be served at its own URL`);
  }
  return response;
};
