import { test } from "node:test";
import assert from "node:assert/strict";
import { authenticatedLocalFetch } from "../src/enrichment/auth.js";

test("local LLM requests use the stored bearer token without following redirects", async () => {
  const calls: RequestInit[] = [];
  const fetcher = authenticatedLocalFetch(async (_url, init) => {
    calls.push(init ?? {});
    return new Response("ok");
  }, () => "stored-token");
  await fetcher(new URL("http://127.0.0.1:8000/v1/models"), { signal: AbortSignal.timeout(1000) });
  await fetcher(new URL("http://127.0.0.1:8000/v1/chat/completions"), { method: "POST", headers: { "content-type": "application/json" } });
  for (const call of calls) {
    assert.equal(new Headers(call.headers).get("authorization"), "Bearer stored-token");
    assert.equal(call.redirect, "error");
  }
  assert.equal(new Headers(calls[1]?.headers).get("content-type"), "application/json");
});

test("invalid or missing key fails before sending a request", async () => {
  let sent = false;
  for (const value of ["", "invalid\nkey", "invalid key"]) {
    const fetcher = authenticatedLocalFetch(async () => { sent = true; return new Response(); }, () => value);
    await assert.rejects(fetcher(new URL("http://127.0.0.1:8000/v1/models")), /API key/);
  }
  assert.equal(sent, false);
});
