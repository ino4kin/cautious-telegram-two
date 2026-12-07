import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createAppServer } from "../server.mjs";

let server;
let base;

before(async () => {
  server = createAppServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => new Promise((resolve) => server.close(resolve)));

const post = (body) =>
  fetch(`${base}/api/triage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

const MANUAL = { status: "manual_review", topic: null, draft: null };

for (const [text, topic] of [
  ["Когда будет доставка?", "delivery"],
  ["Какая цена у товара?", "pricing"],
  ["Здравствуйте, нужна консультация", "other"],
]) {
  test(`корректная заявка (${topic}) -> ready с темой и черновиком`, async () => {
    const res = await post({ text });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.status, "ready");
    assert.equal(body.topic, topic);
    assert.ok(body.draft.length > 0);
  });
}

for (const marker of ["[error]", "[bad-json]", "[bad-topic]", "[empty-draft]"]) {
  test(`сбой модели ${marker} -> manual_review`, async () => {
    const res = await post({ text: `Вопрос ${marker}` });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), MANUAL);
  });
}

test("медленная модель [timeout] -> manual_review быстрее 1 с", async () => {
  const started = Date.now();
  const res = await post({ text: "Вопрос [timeout]" });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), MANUAL);
  assert.ok(Date.now() - started < 1000, "ответ должен прийти по таймауту 300 мс");
});

for (const [name, body] of [
  ["пустая строка", { text: "" }],
  ["только пробелы", { text: "   " }],
  ["нет поля text", {}],
  ["text не строка", { text: 42 }],
  ["JSON не объект", "null"],
  ["битый JSON", "{oops"],
]) {
  test(`невалидный ввод (${name}) -> 400`, async () => {
    const res = await post(body);
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { status: "invalid_input" });
  });
}
