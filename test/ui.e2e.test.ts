import assert from "node:assert/strict";
import { once } from "node:events";
import { resolve } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright";
import { createApplicationOperations } from "../src/application/operations.js";
import { loadConfig } from "../src/config.js";
import { openDatabase } from "../src/db/database.js";
import { createAppServer } from "../src/server.js";
import type { Fetch } from "../src/sources/resolver.js";

async function waitUntil(predicate: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error("database state did not update before timeout");
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 10));
  }
}

test("translated title and body are displayed with the original title below", async (context) => {
  const database = openDatabase(":memory:");
  context.after(() => database.close());
  const at = "2026-08-15T00:00:00.000Z";
  database.prepare(`INSERT INTO items(id, canonical_url, title, discovered_at, feed_content, extraction_status, created_at, updated_at)
    VALUES (1, 'https://www.tsuyukimakoto.com/article/', 'Original title', ?, 'Original body', 'available', ?, ?)`).run(at, at, at);
  database.prepare(`INSERT INTO item_analyses(item_id, kind, model_id, prompt_version, summary_ja, key_points_json, analyzed_at)
    VALUES (1, 'analysis', 'fixture', 'v1', '要約', '[]', ?)`).run(at);
  database.prepare(`INSERT INTO item_analyses(item_id, kind, model_id, prompt_version, translated_title, translated_content, analyzed_at)
    VALUES (1, 'translation', 'fixture', 'v1', '日本語のタイトル', '日本語の本文', ?)`).run(at);
  const server = createAppServer(resolve(process.cwd(), "public"), createApplicationOperations(database, loadConfig({ NEWSZNAC_PORT: "0" })));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  context.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const browser = await chromium.launch({ headless: true });
  context.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(`http://127.0.0.1:${address.port}`);
  await page.locator("#filter-all").click();
  await page.locator(".article-card").first().click();
  assert.equal(await page.locator(".reader-content h1").textContent(), "日本語のタイトル");
  assert.equal(await page.locator(".original-title").textContent(), "Original title");
  const hatenaLink = page.locator("#hatena-link");
  assert.equal(await hatenaLink.getAttribute("href"), "https://b.hatena.ne.jp/entry/s/www.tsuyukimakoto.com/article/");
  assert.equal(await hatenaLink.getAttribute("target"), "_blank");
  assert.match(await hatenaLink.getAttribute("rel") ?? "", /noopener/);
  await page.evaluate(() => { (window as any).openedUrl = null; window.open = ((url: string | URL | undefined) => { (window as any).openedUrl = url; return null; }) as typeof window.open; });
  await page.keyboard.press("h");
  assert.equal(await page.evaluate(() => (window as any).openedUrl), "https://b.hatena.ne.jp/entry/s/www.tsuyukimakoto.com/article/");
  await page.locator("#search").fill("h");
  await page.evaluate(() => { (window as any).openedUrl = null; });
  await page.keyboard.press("h");
  assert.equal(await page.evaluate(() => (window as any).openedUrl), null);
  await page.locator("#stored-content-button").click();
  assert.equal(await page.locator(".article-body").textContent(), "日本語の本文");
});

test("bulk read confirms the global scope and refreshes the article list", async (context) => {
  const database = openDatabase(":memory:");
  context.after(() => database.close());
  const at = "2026-08-15T00:00:00.000Z";
  const insert = database.prepare("INSERT INTO items(id, canonical_url, title, discovered_at, extraction_status, created_at, updated_at) VALUES (?, ?, ?, ?, 'available', ?, ?)");
  const analysis = database.prepare("INSERT INTO item_analyses(item_id, kind, model_id, prompt_version, summary_ja, labels_json, priority, key_points_json, item_type, original_language, analyzed_at) VALUES (?, 'analysis', 'fixture', 'v1', 'Summary', '[]', 50, '[]', 'article', 'ja', ?)");
  for (let id = 1; id <= 25; id++) {
    insert.run(id, `https://www.tsuyukimakoto.com/${id}`, `Article ${id}`, at, at, at);
    if (id !== 25) analysis.run(id, at);
  }
  const operations = createApplicationOperations(database, loadConfig({ NEWSZNAC_PORT: "0" }));
  await operations.execute("article.save", { articleId: 1, saved: true }, "web");
  const server = createAppServer(resolve(process.cwd(), "public"), operations);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  context.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const browser = await chromium.launch({ headless: true });
  context.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(`http://127.0.0.1:${address.port}`);
  await page.locator("#filter-all").click();
  const button = page.locator("#mark-unprotected-read");
  await button.waitFor();
  page.once("dialog", async (dialog) => { assert.match(dialog.message(), /全記事が対象/); await dialog.dismiss(); });
  await button.click();
  assert.equal(database.prepare("SELECT count(*) AS count FROM item_user_states WHERE is_read = 1").get()?.count, 0);
  page.once("dialog", async (dialog) => { await dialog.accept(); });
  await button.click();
  await page.getByText("23件を既読にしました").waitFor();
  assert.equal(database.prepare("SELECT count(*) AS count FROM item_user_states WHERE is_read = 1").get()?.count, 23);
  assert.equal(database.prepare("SELECT is_read FROM item_user_states WHERE item_id=1").get()?.is_read, 0);
  assert.equal(database.prepare("SELECT is_read FROM item_user_states WHERE item_id=25").get(), undefined);
  await page.getByRole("heading", { name: "Article 1", exact: true }).first().waitFor();
  await page.locator("#filter-recommended").click();
  await button.waitFor({ state: "hidden" });
});

test("keyboard-only reading, translation, saving, unread toggle, and search", async (context) => {
  const database = openDatabase(":memory:");
  context.after(() => database.close());
  const timestamp = "2026-08-15T00:00:00.000Z";
  const insert = database.prepare(`
    INSERT INTO items(id, canonical_url, title, published_at, discovered_at, feed_content,
      extraction_status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'available', ?, ?)
  `);
  insert.run(1, "https://example.com/1", "First", "2026-08-15T02:00:00.000Z", timestamp, "First body ".repeat(800), timestamp, timestamp);
  insert.run(2, "https://example.com/2", "Second", "2026-08-15T01:00:00.000Z", timestamp, "Second body ".repeat(800), timestamp, timestamp);
  for (let id = 3; id <= 30; id += 1) {
    const publishedAt = new Date(Date.parse("2026-08-15T00:00:00.000Z") - id * 3_600_000).toISOString();
    insert.run(id, `https://example.com/${id}`, `Article ${id}`, publishedAt, timestamp, `Body ${id}`, timestamp, timestamp);
  }
  insert.run(31, "https://example.com/31", "Pending article", "2026-08-14T20:00:00.000Z", timestamp, "Pending body", timestamp, timestamp);
  database.prepare(`
    INSERT INTO jobs(type, item_id, payload_json, status, available_at, created_at, updated_at)
    VALUES ('analysis', 31, '{}', 'pending', ?, ?, ?)
  `).run(timestamp, timestamp, timestamp);
  database.prepare(`
    INSERT INTO items(id, canonical_url, title, published_at, discovered_at,
      extraction_status, created_at, updated_at)
    VALUES (32, 'https://example.com/32', 'Failed article', '2026-08-14T19:00:00.000Z', ?, 'failed', ?, ?)
  `).run(timestamp, timestamp, timestamp);
  insert.run(33, "https://example.com/33", "Analysis failed article", "2026-08-14T18:00:00.000Z", timestamp, "Analysis failed body", timestamp, timestamp);
  database.prepare(`
    INSERT INTO jobs(type, item_id, payload_json, status, attempts, max_attempts,
      available_at, last_error, created_at, updated_at)
    VALUES ('analysis', 33, '{}', 'failed', 5, 5, ?, 'invalid JSON', ?, ?)
  `).run(timestamp, timestamp, timestamp);
  const insertAnalysis = database.prepare(`
    INSERT INTO item_analyses(item_id, kind, model_id, prompt_version, summary_ja,
      labels_json, priority, key_points_json, item_type, original_language, analyzed_at)
    VALUES (?, 'analysis', 'qwen', 'v1', ?, ?, 80, ?, 'article', 'en', ?)
  `);
  insertAnalysis.run(1, "First summary", '["AI","Research"]',
    '[{"headline":"First point","detail":"First detail explains the article."},{"headline":"Second point","detail":""}]', timestamp);
  insertAnalysis.run(2, "Second summary", '["Business"]',
    '[{"headline":"Updated point","detail":"Updated detail explains the claim."}]', timestamp);
  for (let id = 3; id <= 30; id += 1) {
    insertAnalysis.run(id, `Summary ${id}`, '[]', '[]', timestamp);
  }
  database.prepare(`
    INSERT INTO item_recommendations(target_item_id, source_item_id, score, model_id, input_version, calculated_at)
    VALUES (2, 1, 0.91, 'embed-model', 'embedding-v1', ?)
  `).run(timestamp);
  const config = loadConfig({ NEWSZNAC_PORT: "0", NEWSZNAC_EMBEDDING_MODEL: "embed-model" });
  let chatShouldFail = false;
  const feed = `<?xml version="1.0"?><rss><channel><title>New source</title><item><title>Preview article</title><link>https://example.com/preview</link></item></channel></rss>`;
  const fetcher: Fetch = async (input) => {
    const url = String(input);
    if (url.endsWith("/models")) return Response.json({ data: [{ id: "qwen" }] });
    if (url.endsWith("/chat/completions")) return chatShouldFail
      ? new Response("model unavailable", { status: 503 })
      : Response.json({ choices: [{ message: { content: "この記事の重要点はローカル処理です。" } }] });
    if (url === "https://example.com/feed.xml") return new Response(feed, { headers: { "content-type": "application/rss+xml" } });
    if (url === "https://example.com/32") return new Response("<main><h1>Recovered article</h1><p>Recovered body for analysis.</p></main>");
    throw new Error(`unexpected request: ${url}`);
  };
  const operations = createApplicationOperations(database, config, fetcher);
  const server = createAppServer(resolve(process.cwd(), "public"), operations);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  context.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address === "object");

  const browser = await chromium.launch({ headless: true });
  context.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(5_000);
  await page.goto(`http://127.0.0.1:${address.port}`);

  await page.locator("#filter-recommended.active").waitFor();
  assert.equal(await page.locator("#stream-title").textContent(), "読むべきかも？");
  assert.equal(await page.locator(".reader-content h1").textContent(), "Second");
  await page.locator("#filter-all").click();
  await page.locator(".reader-content h1").getByText("First", { exact: true }).waitFor();
  assert.equal(await page.locator(".reader-content h1").textContent(), "First");
  assert.equal(await page.locator("#total-count").textContent(), "30");
  assert.equal(await page.locator("#pending-count").textContent(), "1");
  assert.equal(await page.locator("#failed-count").textContent(), "1");
  assert.equal(await page.locator("#analysis-failed-count").textContent(), "1");
  assert.equal(await page.locator("#runtime-status").textContent(), "SQLite · ローカルLLM (qwen) · 推薦 1");
  assert.equal(await page.locator(".reader-summary p").textContent(), "First summary");
  assert.deepEqual(await page.locator(".key-point-headline").allTextContents(), ["First point", "Second point"]);
  assert.deepEqual(await page.locator(".key-point-detail").allTextContents(), ["First detail explains the article."]);
  assert.equal(await page.locator(".article-body").count(), 0);
  assert.equal(await page.locator("#hide-read").isChecked(), true);
  assert.equal(await page.locator("#original-link").getAttribute("target"), "_blank");
  assert.match(await page.locator("#original-link").getAttribute("rel") ?? "", /noopener/);
  assert.match(await page.locator(".article-card.selected .publication").textContent() ?? "", /2026\/08\/15/);
  await Promise.all([
    page.waitForResponse((response) => response.url().endsWith("/api/operations/article.readLater")),
    page.waitForResponse((response) => response.url().includes("/api/items?unread=true")),
    page.keyboard.press("b"),
  ]);
  assert.equal(await page.locator(".article-card.selected h2").textContent(), "Second");
  await Promise.all([
    page.waitForResponse((response) => response.url().endsWith("/api/operations/article.readLater")),
    page.waitForResponse((response) => response.url().includes("/api/items?unread=true")),
    page.keyboard.press("b"),
  ]);
  assert.equal(await page.locator("#read-later-count").textContent(), "2");
  await Promise.all([
    page.waitForResponse((response) => response.url().includes("readLater=true")),
    page.locator("#filter-read-later").click(),
  ]);
  assert.equal(await page.locator("#stream-title").textContent(), "あとで読む");
  assert.deepEqual(await page.locator(".article-card h2").allTextContents(), ["First", "Second"]);
  assert.equal(await page.locator(".read-later-check").count(), 2);
  assert.deepEqual(await page.locator(".read-later-check").evaluateAll((nodes) => nodes.map((node) => (node as HTMLInputElement).checked)), [true, true]);
  assert.equal(await page.locator(".article-title-link", { hasText: "First" }).getAttribute("href"), "https://example.com/1");
  assert.equal(await page.locator(".article-title-link", { hasText: "First" }).getAttribute("target"), "_blank");
  assert.equal(await page.locator("#read-later-selection").textContent(), "2件を選択");
  await Promise.all([
    page.waitForResponse((response) => response.url().endsWith("/api/operations/article.readLaterBatch")),
    page.waitForResponse((response) => response.url().includes("readLater=true")),
    page.locator("#remove-read-later").click(),
  ]);
  assert.equal(database.prepare("SELECT count(*) AS count FROM item_user_states WHERE is_read_later=1").get()?.count, 0);
  assert.equal(await page.locator(".article-card").count(), 0);

  await page.evaluate(async () => {
    for (const articleId of [1, 2]) {
      await fetch("/api/operations/article.readLater", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ articleId, readLater: true }) });
    }
  });
  await Promise.all([
    page.waitForResponse((response) => response.url().includes("readLater=true")),
    page.locator("#filter-read-later").click(),
  ]);

  await page.locator("#article-list").focus();
  await Promise.all([
    page.waitForResponse((response) => response.url().endsWith("/api/operations/article.readLater")),
    page.keyboard.press("j"),
  ]);
  assert.equal(await page.locator(".article-card.selected h2").textContent(), "Second");
  assert.equal(database.prepare("SELECT is_read_later FROM item_user_states WHERE item_id=1").get()?.is_read_later, 0);
  await page.keyboard.press("k");
  assert.equal(await page.locator(".article-card.selected h2").textContent(), "First");
  assert.equal(database.prepare("SELECT is_read_later FROM item_user_states WHERE item_id=2").get()?.is_read_later, 1);

  await page.evaluate(async () => {
    for (const articleId of [1, 2]) {
      await fetch("/api/operations/article.readLater", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ articleId, readLater: false }) });
      await fetch("/api/operations/article.read", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ articleId, read: false }) });
    }
  });
  await Promise.all([
    page.waitForResponse((response) => !response.url().includes("readLater") && response.url().includes("/api/items")),
    page.locator("#filter-all").click(),
  ]);
  assert.equal(await page.locator(".article-card.selected h2").textContent(), "First");
  await Promise.all([
    page.waitForResponse((response) => response.url().includes("status=pending")),
    page.locator("#filter-pending").click(),
  ]);
  assert.equal(await page.locator("#stream-title").textContent(), "準備中");
  assert.deepEqual(await page.locator(".article-card h2").allTextContents(), ["Pending article"]);
  assert.equal(await page.locator(".analysis-pending h2").textContent(), "要約を準備しています");
  await Promise.all([
    page.waitForResponse((response) => response.url().includes("status=failed")),
    page.locator("#filter-failed").click(),
  ]);
  assert.equal(await page.locator("#stream-title").textContent(), "取得失敗");
  assert.deepEqual(await page.locator(".article-card h2").allTextContents(), ["Failed article"]);
  assert.equal(await page.locator("#retry-article").textContent(), "本文を再取得");
  await Promise.all([
    page.waitForResponse((response) => response.url().endsWith("/api/operations/article.retry")),
    page.waitForResponse((response) => response.url().includes("status=pending")),
    page.locator("#retry-article").click(),
  ]);
  assert.equal(database.prepare("SELECT extraction_status FROM items WHERE id=32").get()?.extraction_status, "available");
  assert.equal(await page.locator("#stream-title").textContent(), "準備中");
  assert.equal(await page.locator(".article-card.selected h2").textContent(), "Failed article");
  assert.equal(await page.locator("#pending-count").textContent(), "2");
  await Promise.all([
    page.waitForResponse((response) => response.url().includes("status=analysis_failed")),
    page.locator("#filter-analysis_failed").click(),
  ]);
  assert.equal(await page.locator("#stream-title").textContent(), "分析失敗");
  assert.deepEqual(await page.locator(".article-card h2").allTextContents(), ["Analysis failed article"]);
  assert.equal(await page.locator("#retry-article").textContent(), "分析を再試行");
  await Promise.all([
    page.waitForResponse((response) => response.url().endsWith("/api/operations/article.analysis.retry")),
    page.waitForResponse((response) => response.url().includes("status=pending")),
    page.locator("#retry-article").click(),
  ]);
  assert.equal(await page.locator("#stream-title").textContent(), "準備中");
  assert.equal(await page.locator(".article-card.selected h2").textContent(), "Analysis failed article");
  assert.equal(await page.locator("#analysis-failed-count").textContent(), "0");
  assert.equal(await page.locator("#pending-count").textContent(), "3");
  await Promise.all([
    page.waitForResponse((response) => !response.url().includes("status=") && response.url().includes("/api/items")),
    page.locator("#filter-all").click(),
  ]);
  await Promise.all([
    page.waitForResponse((response) => response.url().endsWith("/api/operations/article.interest")),
    page.locator("#interest-button").click(),
  ]);
  assert.equal(database.prepare("SELECT interest FROM item_user_states WHERE item_id=1").get()?.interest, "interested");
  assert.equal(await page.locator("#interest-button").getAttribute("aria-pressed"), "true");
  await Promise.all([
    page.waitForResponse((response) => response.url().includes("/api/items?interested=true")),
    page.locator("#filter-interested").click(),
  ]);
  assert.equal(await page.locator(".article-card h2").textContent(), "First");
  await Promise.all([
    page.waitForResponse((response) => response.url().includes("/api/items?unread=true")),
    page.locator("#filter-all").click(),
  ]);
  const readerScrollBefore = await page.locator("#reader").evaluate((element) => element.scrollTop);
  await page.locator("#article-list").evaluate((element) => { element.scrollTop = 500; element.dispatchEvent(new Event("scroll")); });
  assert.ok(await page.locator("#article-list").evaluate((element) => element.scrollTop) > 0);
  assert.equal(await page.locator("#reader").evaluate((element) => element.scrollTop), readerScrollBefore);
  await Promise.all([
    page.waitForResponse((response) => response.url().endsWith("/api/operations/article.read")),
    page.waitForResponse((response) => response.url().includes("/api/items?unread=true")),
    page.keyboard.press("j"),
  ]);
  assert.equal(await page.locator(".article-card.selected h2").textContent(), "Second");
  assert.equal(await page.locator(".article-card h2", { hasText: "First" }).count(), 0);
  assert.equal(await page.locator("#visible-count").textContent(), "20件を読込");
  assert.equal(await page.evaluate(() => localStorage.getItem("newzsnac.hideRead")), "true");
  await page.locator("#article-list").focus();
  await Promise.all([
    page.waitForResponse((response) => response.url().endsWith("/api/operations/article.read")),
    page.waitForResponse((response) => response.url().includes("/api/items?unread=true")),
    page.keyboard.press("j"),
  ]);
  assert.equal(await page.locator(".article-card.selected h2").textContent(), "Article 3");
  await page.keyboard.press("k");
  assert.equal(await page.locator(".article-card.selected h2").textContent(), "Second");
  assert.equal(database.prepare("SELECT is_read FROM item_user_states WHERE item_id=3").get()?.is_read ?? 0, 0);
  await page.keyboard.press("k");
  assert.equal(await page.locator(".article-card.selected h2").textContent(), "First");
  assert.equal(database.prepare("SELECT is_read FROM item_user_states WHERE item_id=3").get()?.is_read ?? 0, 0);
  await page.keyboard.press("j");
  assert.equal(await page.locator(".article-card.selected h2").textContent(), "Second");
  await Promise.all([
    page.waitForResponse((response) => response.url().endsWith("/api/operations/article.read")),
    page.keyboard.press("u"),
  ]);
  assert.equal(database.prepare("SELECT is_read FROM item_user_states WHERE item_id=2").get()?.is_read, 0);
  await Promise.all([
    page.waitForResponse((response) => response.url().includes("/api/items") && !response.url().includes("unread=true")),
    page.locator("#hide-read").uncheck(),
  ]);
  assert.equal(await page.locator(".article-card.selected h2").textContent(), "Second");
  assert.match(await page.locator(".recommendation-note").textContent() ?? "", /First.*91%/);
  const chatQuestion = page.locator("#chat-question");
  await chatQuestion.fill("日本語入力中 j k b / s i u t o");
  await chatQuestion.press("Escape");
  assert.equal(await page.evaluate(() => document.activeElement?.id), "chat-question");
  await chatQuestion.evaluate((element) => { element.dataset.testIdentity = "stable-chat-editor"; });
  await Promise.all([
    page.waitForResponse((response) => response.url().includes("/api/items?unread=true")),
    page.locator("#hide-read").evaluate((element) => {
      (element as HTMLInputElement).checked = true;
      element.dispatchEvent(new Event("change", { bubbles: true }));
    }),
  ]);
  assert.equal(await page.evaluate(() => document.activeElement?.id), "chat-question");
  assert.equal(await page.locator("#chat-question").getAttribute("data-test-identity"), "stable-chat-editor");
  assert.equal(await page.locator("#chat-question").inputValue(), "日本語入力中 j k b / s i u t o");
  assert.equal(database.prepare("SELECT is_read_later FROM item_user_states WHERE item_id=2").get()?.is_read_later ?? 0, 0);
  await Promise.all([
    page.waitForResponse((response) => response.url().includes("/api/items") && !response.url().includes("unread=true")),
    page.locator("#hide-read").evaluate((element) => {
      (element as HTMLInputElement).checked = false;
      element.dispatchEvent(new Event("change", { bubbles: true }));
    }),
  ]);
  const titleBeforeComposition = await page.locator(".reader-content h1").textContent();
  await page.evaluate(() => document.dispatchEvent(new KeyboardEvent("keydown", {
    key: "j", code: "KeyJ", bubbles: true, isComposing: true,
  })));
  await page.waitForTimeout(50);
  assert.equal(await page.locator(".reader-content h1").textContent(), titleBeforeComposition);
  assert.equal(database.prepare("SELECT is_read FROM item_user_states WHERE item_id=2").get()?.is_read ?? 0, 0);
  await page.locator("#article-list").focus();
  await Promise.all([
    page.waitForResponse((response) => response.url().endsWith("/api/operations/article.interest")),
    page.keyboard.press("i"),
  ]);
  assert.equal(database.prepare("SELECT interest FROM item_user_states WHERE item_id=2").get()?.interest, "interested");
  await Promise.all([
    page.waitForResponse((response) => response.url().endsWith("/api/operations/article.interest")),
    page.locator("#interest-button").click(),
  ]);
  assert.equal(database.prepare("SELECT interest FROM item_user_states WHERE item_id=2").get()?.interest, null);
  const interestState = database.prepare("SELECT is_read,is_saved FROM item_user_states WHERE item_id=2").get();
  assert.equal(interestState?.is_read, 0);
  assert.equal(interestState?.is_saved, 0);
  await page.locator("#search").focus();
  await page.keyboard.type("j");
  assert.equal(await page.locator(".article-card.selected h2").textContent(), "Second");
  assert.equal(await page.locator(".reader-summary p").textContent(), "Second summary");
  await page.locator("#search").fill("Second");
  await Promise.all([
    page.waitForResponse((response) => response.url().includes("/api/items?q=Second")),
    page.locator("#search").press("Enter"),
  ]);
  assert.equal(await page.locator(".article-card.selected h2").textContent(), "Second");
  assert.equal(await page.locator(".reader-summary p").textContent(), "Second summary");
  assert.equal(await page.locator(".key-point-headline").textContent(), "Updated point");
  assert.equal(await page.locator(".key-point-detail").textContent(), "Updated detail explains the claim.");
  await page.locator("#article-list").focus();
  await page.keyboard.press("Space");
  assert.equal(await page.locator("#mode").textContent(), "精読モード");
  assert.equal(await page.locator(".article-body").count(), 1);
  const listScrollBefore = await page.locator("#article-list").evaluate((element) => element.scrollTop);
  await page.locator("#reader").evaluate((element) => { element.scrollTop = 400; });
  assert.ok(await page.locator("#reader").evaluate((element) => element.scrollTop) > 0);
  assert.equal(await page.locator("#article-list").evaluate((element) => element.scrollTop), listScrollBefore);
  await Promise.all([page.waitForResponse((response) => response.url().endsWith("/api/operations/article.save")), page.keyboard.press("s")]);
  await page.locator("#article-list").focus();
  await page.keyboard.press("u");
  await waitUntil(() => database.prepare("SELECT is_read FROM item_user_states WHERE item_id=2").get()?.is_read === 1);
  await page.locator("#article-list").focus();
  await page.keyboard.press("t");
  await waitUntil(() => database.prepare("SELECT count(*) count FROM jobs WHERE item_id=2 AND type='translation'").get()?.count === 1);
  assert.equal(await page.locator(".article-card.selected .badge").textContent(), "翻訳中");
  assert.equal(database.prepare("SELECT is_read FROM item_user_states WHERE item_id=1").get()?.is_read, 1);
  const secondState = database.prepare("SELECT is_read,is_saved FROM item_user_states WHERE item_id=2").get();
  assert.equal(secondState?.is_read, 1);
  assert.equal(secondState?.is_saved, 1);
  assert.equal(database.prepare("SELECT count(*) count FROM jobs WHERE item_id=2 AND type='translation'").get()?.count, 1);
  await page.keyboard.press("/");
  assert.equal(await page.evaluate(() => document.activeElement?.id), "search");
  await page.locator("#search").fill("First");
  await Promise.all([
    page.waitForResponse((response) => response.url().includes("/api/items?q=First")),
    page.locator("#search").press("Enter"),
  ]);
  assert.equal(await page.locator(".article-card.selected h2").textContent(), "First");

  await page.locator("#chat-question").fill("この記事で最も重要な点は？");
  await Promise.all([
    page.waitForResponse((response) => response.url().endsWith("/api/operations/article.chat.ask")),
    page.locator("#article-chat button[type=submit]").click(),
  ]);
  assert.equal(await page.locator(".chat-message.assistant .chat-content").textContent(), "この記事の重要点はローカル処理です。");
  assert.equal(database.prepare("SELECT count(*) AS count FROM article_chat_messages WHERE item_id=1").get()?.count, 2);
  await page.locator("#handoff-button").click();
  assert.match(await page.locator("#handoff-text").inputValue(), /https:\/\/example\.com\/1/);
  assert.match(await page.locator("#handoff-text").inputValue(), /この記事で最も重要な点は？/);
  await page.reload();
  assert.equal(await page.locator(".chat-message.assistant .chat-content").textContent(), "この記事の重要点はローカル処理です。");
  chatShouldFail = true;
  await page.locator(".article-card", { hasText: "Second" }).click();
  await page.locator("#chat-question").fill("失敗する質問");
  await Promise.all([
    page.waitForResponse((response) => response.url().endsWith("/api/operations/article.chat.ask")),
    page.locator("#article-chat button[type=submit]").click(),
  ]);
  assert.match(await page.locator("#article-chat .chat-error").textContent() ?? "", /HTTP 503/);
  assert.equal(await page.locator(".reader-content h1").textContent(), "Second");
  assert.equal(database.prepare("SELECT count(*) AS count FROM article_chat_messages WHERE item_id=2").get()?.count, 0);

  if (await page.locator("#hide-read").isChecked()) {
    await Promise.all([
      page.waitForResponse((response) => response.url().includes("/api/items") && !response.url().includes("unread=true")),
      page.locator("#hide-read").uncheck(),
    ]);
  }
  await Promise.all([
    page.waitForResponse((response) => response.url().includes("cursor=10")),
    page.locator("#article-list").evaluate((element) => {
      element.scrollTop = element.scrollHeight;
      element.dispatchEvent(new Event("scroll"));
    }),
  ]);
  await Promise.all([
    page.waitForResponse((response) => response.url().includes("cursor=20")),
    page.locator("#article-list").evaluate((element) => {
      element.scrollTop = element.scrollHeight;
      element.dispatchEvent(new Event("scroll"));
    }),
  ]);
  assert.equal(await page.locator("#visible-count").textContent(), "20件を読込");
  assert.equal(await page.locator("#article-spacer").evaluate((element) => element.getBoundingClientRect().height), 20 * 116);
  assert.equal(await page.locator(".article-card", { hasText: "First" }).count(), 0);
  await Promise.all([
    page.waitForResponse((response) => response.url().includes("/api/items?unread=true")),
    page.locator("#hide-read").check(),
  ]);
  const titlesBeforePagedAdvance = await page.locator(".article-card h2").allTextContents();
  assert.ok(titlesBeforePagedAdvance.length >= 2);
  await page.locator("#article-list").focus();
  await Promise.all([
    page.waitForResponse((response) => response.url().endsWith("/api/operations/article.read")),
    page.waitForResponse((response) => response.url().includes("/api/items?unread=true")),
    page.keyboard.press("j"),
  ]);
  assert.equal(await page.locator(".article-card").first().locator("h2").textContent(), titlesBeforePagedAdvance[1]);
  assert.equal(await page.locator(".article-card.selected h2").textContent(), titlesBeforePagedAdvance[1]);

  await page.locator(".discover").click();
  await page.locator("#source-input").fill("https://example.com/feed.xml");
  await page.locator("#source-form button[type=submit]").click();
  await page.locator("#confirm-source").click();
  await waitUntil(() => database.prepare("SELECT count(*) count FROM sources").get()?.count === 1);
  await page.waitForFunction(() => document.querySelector("#source-message")?.textContent?.includes("追加しました"));
  assert.match(await page.locator("#source-message").textContent() ?? "", /追加しました/);
  assert.equal(await page.locator("#source-list .source span").textContent(), "New source");
});

test("the last recommended article can be marked read with j or u", async (context) => {
  const database = openDatabase(":memory:");
  context.after(() => database.close());
  const timestamp = "2026-08-15T00:00:00.000Z";
  for (const [id, title] of [[1, "最後の候補"], [2, "関心記事"]] as const) {
    database.prepare(`INSERT INTO items(id, canonical_url, title, published_at, discovered_at, feed_content, extraction_status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, '本文', 'available', ?, ?)`).run(id, `https://www.tsuyukimakoto.com/${id}`, title, timestamp, timestamp, timestamp, timestamp);
    database.prepare(`INSERT INTO item_analyses(item_id, kind, model_id, prompt_version, summary_ja, labels_json, priority, key_points_json, item_type, original_language, analyzed_at)
      VALUES (?, 'analysis', 'test', 'v1', '要約', '[]', 50, '[]', 'article', 'ja', ?)`).run(id, timestamp);
  }
  database.prepare("INSERT INTO item_user_states(item_id, is_read, interest, updated_at) VALUES (2, 1, 'interested', ?)").run(timestamp);
  database.prepare("INSERT INTO item_recommendations(target_item_id, source_item_id, score, model_id, input_version, calculated_at) VALUES (1, 2, 0.9, 'embed-model', 'embedding-v1', ?)").run(timestamp);
  const config = loadConfig({ NEWSZNAC_PORT: "0", NEWSZNAC_EMBEDDING_MODEL: "embed-model" });
  const server = createAppServer(resolve(process.cwd(), "public"), createApplicationOperations(database, config, async () => Response.json({ data: [] })));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  context.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const browser = await chromium.launch({ headless: true });
  context.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${address.port}`);
  await page.getByRole("heading", { name: "最後の候補", exact: true }).first().waitFor();
  await page.keyboard.press("j");
  await waitUntil(() => database.prepare("SELECT is_read FROM item_user_states WHERE item_id=1").get()?.is_read === 1, 2_000);
  await page.locator("#empty:not([hidden])").waitFor();
  assert.equal(await page.locator(".article-card").count(), 0);
  database.prepare("UPDATE item_user_states SET is_read=0 WHERE item_id=1").run();
  await page.reload();
  await page.getByRole("heading", { name: "最後の候補", exact: true }).first().waitFor();
  await page.keyboard.press("u");
  await waitUntil(() => database.prepare("SELECT is_read FROM item_user_states WHERE item_id=1").get()?.is_read === 1, 2_000);
  await page.locator("#empty:not([hidden])").waitFor();
  assert.equal(await page.locator(".article-card").count(), 0);
  database.prepare("UPDATE item_user_states SET is_read=0 WHERE item_id=1").run();
  await page.reload();
  await page.getByRole("heading", { name: "最後の候補", exact: true }).first().waitFor();
  await page.keyboard.press("b");
  await waitUntil(() => database.prepare("SELECT is_read_later FROM item_user_states WHERE item_id=1").get()?.is_read_later === 1, 2_000);
  await page.locator("#empty:not([hidden])").waitFor();
  assert.equal(await page.locator(".article-card").count(), 0);
});
