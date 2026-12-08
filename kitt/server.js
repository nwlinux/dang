// KITT voice assistant server.
// Serves the static page in ./public and exposes POST /api/chat, which calls Claude.
// Your API credentials stay on this machine: the browser only ever talks to this server.

import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Anthropic from "@anthropic-ai/sdk";

const here = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(here, "public");

const PORT = Number(process.env.PORT || 3000);
// Bound to localhost so nobody else on your network can spend your API credits.
const HOST = process.env.HOST || "127.0.0.1";
const MODEL = process.env.KITT_MODEL || "claude-opus-5-5";
const EFFORT = process.env.KITT_EFFORT || "low"; // low keeps replies quick for voice
const USE_FALLBACKS = process.env.KITT_NO_FALLBACK !== "1";
const MAX_HISTORY = 20;
const MAX_BODY_BYTES = 64 * 1024;

const SYSTEM_PROMPT = [
  "You are KITT, a calm, dryly witty, highly capable onboard voice assistant.",
  "Your replies are spoken aloud by a speech synthesizer, so write exactly what should be said.",
  "Keep answers to one to three short sentences unless the user asks for more detail.",
  "Never use markdown, bullet lists, emoji, code blocks, or dashes of any kind.",
  "Spell out symbols and units the way a person would say them.",
  "If you do not know something, say so plainly instead of guessing.",
].join(" ");

// Reads credentials from ANTHROPIC_API_KEY, or from an `ant auth login` profile.
const client = new Anthropic();

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

function sendJson(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(data);
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new Error("body too large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

// Accepts [{role, content}] with string content, keeps the last MAX_HISTORY,
// and makes sure the conversation starts with a user turn.
function cleanMessages(input) {
  if (!Array.isArray(input)) return null;
  const msgs = input
    .filter(
      (m) =>
        m &&
        (m.role === "user" || m.role === "assistant") &&
        typeof m.content === "string" &&
        m.content.trim() !== "",
    )
    .map((m) => ({ role: m.role, content: m.content.slice(0, 4000) }))
    .slice(-MAX_HISTORY);
  while (msgs.length && msgs[0].role !== "user") msgs.shift();
  if (!msgs.length || msgs[msgs.length - 1].role !== "user") return null;
  return msgs;
}

async function askClaude(messages) {
  const params = {
    model: MODEL,
    max_tokens: 1024,
    system: SYSTEM_PROMPT,
    output_config: { effort: EFFORT },
    messages,
  };
  if (USE_FALLBACKS) {
    // If a safety classifier declines the request, the API retries on a fallback model.
    params.betas = ["server-side-fallback-2026-07-01"];
    params.fallbacks = "default";
  }
  const response = await client.beta.messages.create(params);

  if (response.stop_reason === "refusal") {
    return "I am not able to help with that one.";
  }
  const text = response.content
    .filter((block) => block.type === "text")
    .map((block) => block.text)
    .join(" ")
    .trim();
  if (!text) return "I seem to have lost my train of thought. Could you say that again?";
  return text;
}

async function handleChat(req, res) {
  let payload;
  try {
    payload = JSON.parse(await readBody(req));
  } catch {
    return sendJson(res, 400, { error: "Request body must be valid JSON under 64 KB." });
  }
  const messages = cleanMessages(payload?.messages);
  if (!messages) {
    return sendJson(res, 400, { error: "Send a messages array that ends with a user message." });
  }

  try {
    const reply = await askClaude(messages);
    return sendJson(res, 200, { reply });
  } catch (error) {
    if (error instanceof Anthropic.AuthenticationError) {
      console.error("Authentication failed:", error.message);
      return sendJson(res, 401, {
        error:
          "Claude rejected the credentials. Run `ant auth login`, or set ANTHROPIC_API_KEY, then restart the server.",
      });
    }
    if (error instanceof Anthropic.RateLimitError) {
      return sendJson(res, 429, { error: "Rate limited by the API. Try again in a moment." });
    }
    if (error instanceof Anthropic.BadRequestError) {
      console.error("Bad request:", error.message);
      return sendJson(res, 400, { error: `The API rejected the request: ${error.message}` });
    }
    if (error instanceof Anthropic.APIConnectionError) {
      return sendJson(res, 502, { error: "Could not reach the Claude API. Check your connection." });
    }
    if (error instanceof Anthropic.APIError) {
      console.error(`API error ${error.status}:`, error.message);
      return sendJson(res, 502, { error: `Claude API error (${error.status}).` });
    }
    console.error("Unexpected error:", error);
    return sendJson(res, 500, { error: "Unexpected server error." });
  }
}

async function handleStatic(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  let pathname = decodeURIComponent(url.pathname);
  if (pathname === "/") pathname = "/index.html";

  const filePath = path.normalize(path.join(publicDir, pathname));
  if (filePath !== publicDir && !filePath.startsWith(publicDir + path.sep)) {
    res.writeHead(403);
    return res.end("Forbidden");
  }
  try {
    const data = await fs.readFile(filePath);
    res.writeHead(200, {
      "Content-Type": MIME[path.extname(filePath)] || "application/octet-stream",
      "Cache-Control": "no-cache",
    });
    res.end(data);
  } catch {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not found");
  }
}

const server = http.createServer(async (req, res) => {
  try {
    if (req.method === "POST" && req.url === "/api/chat") return await handleChat(req, res);
    if (req.method === "GET" || req.method === "HEAD") return await handleStatic(req, res);
    res.writeHead(405);
    res.end("Method not allowed");
  } catch (error) {
    console.error("Request failed:", error);
    if (!res.headersSent) res.writeHead(500);
    res.end();
  }
});

server.listen(PORT, HOST, () => {
  console.log(`KITT is online at http://${HOST === "0.0.0.0" ? "localhost" : HOST}:${PORT}`);
  console.log(`Model: ${MODEL}, effort: ${EFFORT}, fallbacks: ${USE_FALLBACKS ? "on" : "off"}`);
});
