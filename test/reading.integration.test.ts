import assert from "node:assert/strict";
import { test } from "node:test";
import { openDatabase } from "../src/db/database.js";
import { ReadingService } from "../src/reading/service.js";
import { createApplicationOperations } from "../src/application/operations.js";
import { loadConfig } from "../src/config.js";

function insertItem(database: ReturnType<typeof openDatabase>, id: number, discoveredAt: string, minutes: number, analyzed = true): void {
  database.prepare(`
    INSERT INTO items(id, canonical_url, title, published_at, discovered_at, feed_content,
      extraction_status, estimated_reading_minutes, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, 'available', ?, ?, ?)
  `).run(id, `https://example.com/${id}`, `Article ${id}`, discoveredAt, discoveredAt,
    `searchable body ${id}`, minutes, discoveredAt, discoveredAt);
  if (analyzed) database.prepare(`
    INSERT INTO item_analyses(item_id, kind, model_id, prompt_version, summary_ja,
      labels_json, priority, key_points_json, item_type, original_language, analyzed_at)
    VALUES (?, 'analysis', 'fixture', 'fixture', ?, '[]', 50, '[]', 'article', 'en', ?)
  `).run(id, `Summary ${id}`, discoveredAt);
}

test("bulk read preserves protected articles and unfinished processing", async () => {
  const database = openDatabase(":memory:");
  try {
    const now = "2026-08-15T00:00:00Z";
    for (let id = 1; id <= 11; id++) insertItem(database, id, now, 1, id !== 7 && id !== 8 && id !== 11);
    const reading = new ReadingService(database, "embed-model", "embedding-v1", 0.86);
    reading.setInterest(2, "interested");
    reading.setSaved(3, true);
    reading.setReadLater(4, true);
    reading.setRead(4, false);
    reading.setRead(9, true, new Date("2026-01-01T00:00:00Z"));
    database.prepare("UPDATE items SET extraction_status='failed' WHERE id=8").run();
    database.prepare("INSERT INTO jobs(type, item_id, payload_json, status, available_at, created_at, updated_at) VALUES ('analysis', 11, '{}', 'failed', ?, ?, ?)").run(now, now, now);
    database.prepare("INSERT INTO item_recommendations(target_item_id, source_item_id, score, model_id, input_version, calculated_at) VALUES (5, 2, 0.9, 'embed-model', 'embedding-v1', ?), (6, 2, 0.8, 'embed-model', 'embedding-v1', ?)").run(now, now);
    const operations = createApplicationOperations(database, loadConfig({ NEWSZNAC_EMBEDDING_MODEL: "embed-model" }));
    const result = await operations.execute("article.readUnprotected", {}, "web");
    assert.deepEqual(result.ok && result.data, { count: 3 });
    const states = database.prepare("SELECT item_id, is_read, read_at FROM item_user_states ORDER BY item_id").all();
    assert.deepEqual(states.filter((row) => row.is_read === 1).map((row) => row.item_id), [1, 6, 9, 10]);
    assert.equal(states.find((row) => row.item_id === 9)?.read_at, "2026-01-01T00:00:00.000Z");
    assert.equal(states.find((row) => row.item_id === 11), undefined);
    const repeated = await operations.execute("article.readUnprotected", {}, "web");
    assert.deepEqual(repeated.ok && repeated.data, { count: 0 });
  } finally { database.close(); }
});

test("reading sessions retain order and position when newer items arrive", () => {
  const database = openDatabase(":memory:");
  try {
    insertItem(database, 1, "2026-08-14T22:00:00Z", 4);
    insertItem(database, 2, "2026-08-14T23:00:00Z", 6);
    const reading = new ReadingService(database);
    const baseline = new Date("2026-08-15T00:00:00Z");
    const sessionId = reading.createSession({}, "newest", baseline);
    reading.updateSession(sessionId, 1, 240);
    const before = reading.resumeSession(sessionId);
    assert.deepEqual(before.articles.map((item) => item.id), [2, 1]);

    insertItem(database, 3, "2026-08-15T01:00:00Z", 2);
    const resumed = reading.resumeSession(sessionId);
    assert.deepEqual(resumed.articles.map((item) => item.id), [2, 1]);
    assert.equal(resumed.currentItemId, 1);
    assert.equal(resumed.scrollOffset, 240);
    assert.deepEqual(reading.list({ sort: "newest" }).map((item) => item.id), [3, 2, 1]);
  } finally { database.close(); }
});

test("scrolling alone stays unread while defined actions update state", () => {
  const database = openDatabase(":memory:");
  try {
    insertItem(database, 1, "2026-08-14T22:00:00Z", 4);
    const reading = new ReadingService(database);
    reading.recordScrollOnly(1);
    assert.equal(reading.list()[0]?.isRead, false);
    reading.advanceFrom(1);
    assert.equal(reading.list()[0]?.isRead, true);
    assert.deepEqual(reading.list({ unread: true }).map((item) => item.id), []);
    reading.setSaved(1, true);
    reading.setInterest(1, "interested");
    assert.equal(reading.list()[0]?.isSaved, true);
    assert.equal(reading.list()[0]?.interest, "interested");
    assert.deepEqual(reading.list({ interested: true }).map((item) => item.id), [1]);
    reading.setInterest(1, null);
    assert.equal(reading.list()[0]?.isRead, true);
    assert.equal(reading.list()[0]?.isSaved, true);
  } finally { database.close(); }
});

test("read-later is independent from saved and marks added articles read", () => {
  const database = openDatabase(":memory:");
  try {
    insertItem(database, 1, "2026-08-14T22:00:00Z", 4);
    insertItem(database, 2, "2026-08-14T23:00:00Z", 6);
    const reading = new ReadingService(database);

    reading.setReadLater(1, true, new Date("2026-08-15T01:00:00Z"));
    const queued = reading.list({ readLater: true });
    assert.deepEqual(queued.map((item) => item.id), [1]);
    assert.equal(queued[0]?.isReadLater, true);
    assert.equal(queued[0]?.isRead, true);
    assert.equal(queued[0]?.isSaved, false);
    assert.equal(database.prepare("SELECT read_later_at FROM item_user_states WHERE item_id=1").get()?.read_later_at, "2026-08-15T01:00:00.000Z");

    reading.setSaved(2, true);
    assert.deepEqual(reading.list({ saved: true }).map((item) => item.id), [2]);
    assert.deepEqual(reading.list({ readLater: true }).map((item) => item.id), [1]);

    reading.setReadLater(1, false);
    assert.deepEqual(reading.list({ readLater: true }), []);
    assert.equal(reading.list().find((item) => item.id === 1)?.isRead, true);
  } finally { database.close(); }
});

test("search, smart views, and time budgets work without LM Studio or external network", () => {
  const database = openDatabase(":memory:");
  try {
    insertItem(database, 1, "2026-08-14T22:00:00Z", 4);
    insertItem(database, 2, "2026-08-14T23:00:00Z", 6);
    const reading = new ReadingService(database);
    assert.deepEqual(reading.search("searchable").map((item) => item.id).sort(), [1, 2]);
    const viewId = reading.saveSmartView("local", "body", "newest");
    assert.equal(reading.runSmartView(viewId).length, 2);
    assert.deepEqual(reading.list({ sort: "newest", timeBudgetMinutes: 6 }).map((item) => item.id), [2]);
    reading.setRead(1, true);
    reading.setSaved(2, true);
    assert.equal(reading.list().find((item) => item.id === 1)?.isRead, true);
    assert.equal(reading.list().find((item) => item.id === 2)?.isSaved, true);
  } finally { database.close(); }
});

test("article lists and search can be fetched in bounded pages", () => {
  const database = openDatabase(":memory:");
  try {
    for (let id = 1; id <= 25; id += 1) {
      insertItem(database, id, new Date(Date.parse("2026-08-15T00:00:00Z") + id * 1_000).toISOString(), 1);
    }
    const reading = new ReadingService(database);
    assert.deepEqual(reading.list({ limit: 10, offset: 0 }).map((item) => item.id), [25, 24, 23, 22, 21, 20, 19, 18, 17, 16]);
    assert.deepEqual(reading.list({ limit: 10, offset: 10 }).map((item) => item.id), [15, 14, 13, 12, 11, 10, 9, 8, 7, 6]);
    assert.deepEqual(reading.search("searchable", { limit: 5, offset: 20 }).map((item) => item.id), [5, 4, 3, 2, 1]);
  } finally { database.close(); }
});

test("article list exposes publication time and structured key points", () => {
  const database = openDatabase(":memory:");
  try {
    const publishedAt = "2026-08-14T22:00:00Z";
    insertItem(database, 1, publishedAt, 4, false);
    database.prepare(`
      INSERT INTO item_analyses(item_id, kind, model_id, prompt_version, summary_ja,
        labels_json, priority, key_points_json, item_type, original_language, analyzed_at)
      VALUES (1, 'analysis', 'qwen', 'v1', '短い要約', '["AI","研究"]', 80,
        '[{"headline":"新しい研究結果","detail":"従来手法より精度が向上した。"},{"headline":"実務への影響","detail":""}]', 'article', 'ja', ?)
    `).run(publishedAt);
    const article = new ReadingService(database).list()[0];
    assert.equal(article?.publishedAt, publishedAt);
    assert.equal(article?.summary, "短い要約");
    assert.deepEqual(article?.labels, ["AI", "研究"]);
    assert.deepEqual(article?.keyPoints, [
      { headline: "新しい研究結果", detail: "従来手法より精度が向上した。" },
      { headline: "実務への影響", detail: "" },
    ]);
  } finally { database.close(); }
});

test("ready, pending, and failed articles are returned only from their processing view", () => {
  const database = openDatabase(":memory:");
  try {
    const timestamp = "2026-08-15T00:00:00Z";
    insertItem(database, 1, timestamp, 4, false);
    insertItem(database, 2, timestamp, 4, false);
    database.prepare(`
      INSERT INTO items(id, canonical_url, title, discovered_at, extraction_status, created_at, updated_at)
      VALUES (3, 'https://example.com/3', 'Article 3', ?, 'failed', ?, ?)
    `).run(timestamp, timestamp, timestamp);
    database.prepare(`
      INSERT INTO item_analyses(item_id, kind, model_id, prompt_version, summary_ja,
        labels_json, priority, key_points_json, item_type, original_language, analyzed_at)
      VALUES (1, 'analysis', 'qwen', 'v1', 'Ready summary', '[]', 50, '[]', 'article', 'en', ?)
    `).run(timestamp);

    const reading = new ReadingService(database);
    assert.deepEqual(reading.list().map((item) => item.id), [1]);
    assert.deepEqual(reading.list({ processingState: "pending" }).map((item) => item.id), [2]);
    assert.deepEqual(reading.list({ processingState: "failed" }).map((item) => item.id), [3]);
    assert.deepEqual(reading.search("Article", { processingState: "ready" }).map((item) => item.id), [1]);
    assert.deepEqual(reading.search("Article", { processingState: "pending" }).map((item) => item.id), [2]);
    assert.deepEqual(reading.search("Article", { processingState: "failed" }).map((item) => item.id), [3]);
  } finally { database.close(); }
});
