// 小手机 · 云端中继（Cloudflare Workers 入口）
// 入口只做三件事：CORS、校验 RELAY_SECRET、把请求原样转给唯一的 Durable Object。
// 免费档入口 Worker 每次只有约 10ms CPU，所以这里不解析大请求体，重活都在 DO 里做。

import { RelayHub, RELAY_VERSION } from "./hub.js";

export { RelayHub };

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "content-type, authorization, x-ai-phone-service-key, x-ai-phone-origin",
  "Access-Control-Max-Age": "86400",
};

function withCors(response) {
  const wrapped = new Response(response.body, response);
  for (const [key, value] of Object.entries(CORS_HEADERS)) wrapped.headers.set(key, value);
  return wrapped;
}

function json(data, status = 200) {
  return withCors(new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  }));
}

function safeEqual(a, b) {
  const left = new TextEncoder().encode(String(a));
  const right = new TextEncoder().encode(String(b));
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i += 1) diff |= left[i] ^ right[i];
  return diff === 0;
}

function readProvidedSecret(request) {
  const header = request.headers.get("x-ai-phone-service-key");
  if (header) return header.trim();
  const authorization = request.headers.get("authorization") || "";
  const match = authorization.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : "";
}

function hub(env) {
  return env.RELAY.get(env.RELAY.idFromName("main"));
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS_HEADERS });

    const url = new URL(request.url);
    const action = (url.searchParams.get("action") || url.pathname.replace(/^\/+|\/+$/g, "") || "health").toLowerCase();
    const secret = String(env.RELAY_SECRET || "").trim();
    if (!secret) {
      return json({
        ok: false,
        code: "no_secret",
        error: "中继还没有设置密钥：到 Cloudflare 面板 → 这个 Worker → 设置 → 变量和机密，添加 RELAY_SECRET。",
      }, 503);
    }

    // 切后台交接：用 sendBeacon 发的「简单请求」（text/plain，无自定义头，不触发预检），
    // 密钥放在请求体里。页面被冻结前最可能送达的就是这种请求。
    if (action === "runnow") {
      if (request.method !== "POST") return json({ ok: false, error: "只接受 POST" }, 405);
      const text = (await request.text()).slice(0, 4096);
      let data = null;
      try { data = JSON.parse(text); } catch { data = null; }
      if (!data || !safeEqual(String(data.secret || ""), secret)) return json({ ok: false, code: "unauthorized", error: "中继密钥不对" }, 401);
      return json(await hub(env).runNow(String(data.triggerKey || "")));
    }

    const provided = readProvidedSecret(request);
    if (action === "health" && !provided) {
      return json({
        ok: true,
        service: "ai-phone-relay",
        version: RELAY_VERSION,
        authed: false,
        message: "中继已经在运行。把这个网址和你设置的 RELAY_SECRET 填进小手机：聊天 → 主页 → 离线推送与定时消息 → Cloudflare 中继。",
      });
    }
    if (!provided || !safeEqual(provided, secret)) {
      return json({ ok: false, code: "unauthorized", error: "中继密钥不对" }, 401);
    }

    const target = new URL(request.url);
    target.searchParams.set("action", action);
    const response = await hub(env).fetch(new Request(target.toString(), request));
    return withCors(response);
  },

  async scheduled(_event, env, ctx) {
    ctx.waitUntil(hub(env).tick());
  },
};
