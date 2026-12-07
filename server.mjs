import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { classify } from "./mock-ai.mjs";

const MODEL_TIMEOUT_MS = 300;
const MAX_BODY_BYTES = 100_000;
const TOPICS = new Set(["delivery", "pricing", "other"]);
const MANUAL_REVIEW = { status: "manual_review", topic: null, draft: null };

const html = await readFile(new URL("./index.html", import.meta.url));

class InvalidInput extends Error {}

function json(response, status, body) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}

async function readText(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new InvalidInput("body too large");
    chunks.push(chunk);
  }
  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new InvalidInput("bad json");
  }
  const text = body?.text;
  if (typeof text !== "string" || text.trim() === "") {
    throw new InvalidInput("text must be a non-empty string");
  }
  return text;
}

// Ждём модель не дольше MODEL_TIMEOUT_MS. Сигнал отмены передаём модели,
// а Promise.race гарантирует ответ, даже если провайдер сигнал игнорирует.
async function askModel(text) {
  const controller = new AbortController();
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error("model timeout"));
    }, MODEL_TIMEOUT_MS);
  });
  try {
    return await Promise.race([classify(text, { signal: controller.signal }), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

// Ответ модели — недоверенные данные: проверяем форму, тему и черновик.
function parseModelOutput(raw) {
  try {
    const { topic, draft } = JSON.parse(raw);
    if (!TOPICS.has(topic)) return null;
    if (typeof draft !== "string" || draft.trim() === "") return null;
    return { topic, draft: draft.trim() };
  } catch {
    return null;
  }
}

async function handleTriage(request, response) {
  const text = await readText(request);
  let result = null;
  try {
    result = parseModelOutput(await askModel(text));
  } catch {
    // таймаут или ошибка провайдера — ручной разбор
  }
  if (!result) return json(response, 200, MANUAL_REVIEW);
  return json(response, 200, { status: "ready", ...result });
}

export function createAppServer() {
  return createServer(async (request, response) => {
    if (request.method === "GET" && request.url === "/") {
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      response.end(html);
      return;
    }
    if (request.method !== "POST" || request.url !== "/api/triage") {
      return json(response, 404, { status: "not_found" });
    }
    try {
      await handleTriage(request, response);
    } catch (error) {
      if (error instanceof InvalidInput) return json(response, 400, { status: "invalid_input" });
      json(response, 500, { status: "server_error" });
    }
  });
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  createAppServer().listen(Number(process.env.PORT || 3000), "127.0.0.1");
}
