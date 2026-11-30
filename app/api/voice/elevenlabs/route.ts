import { NextResponse } from "next/server";
import { proxyFetch } from "@/lib/proxy-fetch";

// ElevenLabs 服务端转发：浏览器直连被跨域拦下时，tts-service 会改走这里。
// 只允许 ElevenLabs 官方域名和「合成语音 / 列音色」两个接口，不做通用代理。
export const runtime = "nodejs";
export const maxDuration = 60;

const ALLOWED_HOSTS = new Set([
    "api.elevenlabs.io",
    "api.us.elevenlabs.io",
    "api.eu.residency.elevenlabs.io",
    "api.in.residency.elevenlabs.io",
    "api.sg.residency.elevenlabs.io",
]);
const TTS_PATH = /^\/v1\/text-to-speech\/[A-Za-z0-9_-]{1,64}\?output_format=[a-z0-9_]{1,24}$/;
const VOICES_PATH = /^\/v2\/voices\?[A-Za-z0-9_=&%.~-]{0,600}$/;

function errorJson(status: number, message: string) {
    return NextResponse.json({ detail: { message } }, { status });
}

export async function POST(req: Request) {
    const body = await req.json().catch(() => null) as {
        apiKey?: unknown; baseUrl?: unknown; path?: unknown; method?: unknown; payload?: unknown;
    } | null;
    const apiKey = typeof body?.apiKey === "string" ? body.apiKey.trim() : "";
    const path = typeof body?.path === "string" ? body.path : "";
    if (!apiKey) return errorJson(400, "缺少 ElevenLabs API Key");

    let base: URL;
    try {
        base = new URL(typeof body?.baseUrl === "string" && body.baseUrl ? body.baseUrl : "https://api.elevenlabs.io");
    } catch {
        return errorJson(400, "接口地址格式不对");
    }
    if (base.protocol !== "https:" || !ALLOWED_HOSTS.has(base.hostname)) {
        return errorJson(400, "只支持 ElevenLabs 官方接口地址");
    }

    const isTts = TTS_PATH.test(path);
    if (!isTts && !VOICES_PATH.test(path)) return errorJson(400, "不支持的接口");

    const upstream = await proxyFetch(`${base.origin}${path}`, {
        method: isTts ? "POST" : "GET",
        headers: {
            "xi-api-key": apiKey,
            ...(isTts ? { "Content-Type": "application/json", Accept: "audio/mpeg" } : {}),
        },
        ...(isTts ? { body: JSON.stringify(body?.payload && typeof body.payload === "object" ? body.payload : {}) } : {}),
    }).catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        return errorJson(502, `连接 ElevenLabs 失败：${message}`);
    });

    const contentType = upstream.headers.get("content-type") || (isTts ? "audio/mpeg" : "application/json");
    return new Response(await upstream.arrayBuffer(), {
        status: upstream.status,
        headers: { "Content-Type": contentType, "Cache-Control": "no-store" },
    });
}
