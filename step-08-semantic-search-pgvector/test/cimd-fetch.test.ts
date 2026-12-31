import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchClientMetadataResource } from "../src/cimd-fetch";

// The address ChatGPT really uses as its client ID. Our fetcher downloads this file
// to learn the app's name and allowed return addresses.
const DOC_URL = "https://chatgpt.com/oauth/client.json";

/**
 * A "fake internet": instead of really calling chatgpt.com, the test decides what the
 * remote site answers. This lets us test answers (like a redirect) that we can't make
 * a real site send on purpose. It returns the spy so a test can see how fetch was called.
 */
function remoteSiteAnswers(status: number, headers: Record<string, string> = {}) {
  // A 304 answer must have no body; the others get a tiny JSON body.
  const body = status === 304 ? null : JSON.stringify({ client_id: DOC_URL });
  return vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(body, { status, headers }));
}

// After every test, put the real fetch back, so one test's fake can't leak into the next.
afterEach(() => vi.restoreAllMocks());

describe("CIMD fetcher: redirects are refused", () => {
  // The five "the file is somewhere else" codes. it.each runs the same test once per code.
  it.each([301, 302, 303, 307, 308])("refuses a %i redirect", async (status) => {
    remoteSiteAnswers(status, { Location: "https://evil.example/client.json" });

    // We expect the fetcher to throw an error that names the code, instead of following it.
    await expect(fetchClientMetadataResource(DOC_URL)).rejects.toThrow(`Refused a ${status} redirect`);
  });

  it("asks fetch not to follow redirects by itself", async () => {
    const spy = remoteSiteAnswers(200);
    await fetchClientMetadataResource(DOC_URL);

    // "manual" means fetch hands the redirect to us, so our check above can see and refuse it.
    // Without it, fetch would follow the redirect silently and our check would never run.
    expect(spy.mock.calls[0]?.[1]?.redirect).toBe("manual");
  });
});

describe("CIMD fetcher: normal answers pass through", () => {
  it("lets 304 Not Modified through, so a cached document can be re-used", async () => {
    remoteSiteAnswers(304);

    // Better Auth asks "has it changed?" with If-None-Match; 304 means "no, use your copy".
    const response = await fetchClientMetadataResource(DOC_URL, { headers: { "If-None-Match": '"v1"' } });
    expect(response.status).toBe(304);
  });

  it("lets 200 OK through with the document", async () => {
    remoteSiteAnswers(200);

    const response = await fetchClientMetadataResource(DOC_URL);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ client_id: DOC_URL });
  });
});

describe("CIMD fetcher: unsafe addresses are refused before any download", () => {
  it.each([
    ["plain http", "http://chatgpt.com/oauth/client.json"],
    ["localhost", "https://localhost/client.json"],
    ["a raw IP address", "https://169.254.169.254/client.json"],
    ["an internal name", "https://admin.internal/client.json"],
  ])("refuses %s", async (_label, url) => {
    const spy = remoteSiteAnswers(200);

    await expect(fetchClientMetadataResource(url)).rejects.toThrow("Refused to fetch client metadata");
    // The refusal happens before the network is touched at all.
    expect(spy).not.toHaveBeenCalled();
  });
});
