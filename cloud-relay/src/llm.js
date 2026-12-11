// AI 请求重放与输出处理。
// 规则与 supabase/functions/push-generate 保持一致（同一份客户端快照格式），
// 改动 lib/llm-provider-adapter 的解析或 lib/push-preview-split 的分条规则时需同步这里。

/** @typedef {"openai-compatible" | "anthropic" | "gemini"} ProviderKind */

export const PROVIDER_KINDS = ["openai-compatible", "anthropic", "gemini"];

export function stripHallucinatedTimestamps(text) {
  return String(text || "")
    .replace(/[（(]\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}(?::\d{2})?(?:\s+[^)）]*)?[)）]\s*/g, "")
    .replace(/\(system\s*time\s*[:：][^)]*\)\s*/gi, "");
}

function textFromUnknownContent(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (part && typeof part === "object" && typeof part.text === "string" ? part.text : ""))
      .filter(Boolean)
      .join("\n");
  }
  return content == null ? "" : String(content);
}

/** 非流式 JSON 响应 → 正文（不含思维链）。 */
export function extractResponseText(providerKind, data) {
  if (providerKind === "anthropic") {
    let text = "";
    for (const block of Array.isArray(data?.content) ? data.content : []) {
      if (block?.type === "text") text += block.text ?? "";
    }
    return stripHallucinatedTimestamps(text);
  }
  if (providerKind === "gemini") {
    let text = "";
    for (const part of data?.candidates?.[0]?.content?.parts || []) {
      if (!part?.functionCall && !part?.thought) text += part?.text ?? "";
    }
    return stripHallucinatedTimestamps(text);
  }
  const choice = data?.choices?.[0];
  const messageText = textFromUnknownContent(choice?.message?.content).trim();
  const text = messageText
    || (typeof choice?.text === "string" ? choice.text.trim() : "")
    || (typeof data?.output?.text === "string" ? data.output.text.trim() : "")
    || (typeof data?.response === "string" ? data.response.trim() : "");
  return stripHallucinatedTimestamps(text);
}

/** 兜底：有的中转无视 stream:false 仍回 SSE，按三家格式累积增量。 */
export function extractSseText(providerKind, raw) {
  let text = "";
  for (const line of String(raw || "").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("data:")) continue;
    const payload = trimmed.slice(5).trim();
    if (!payload || payload === "[DONE]") continue;
    let event;
    try { event = JSON.parse(payload); } catch { continue; }
    if (providerKind === "anthropic") {
      if (event?.type === "content_block_delta" && event.delta?.type === "text_delta") text += event.delta.text ?? "";
    } else if (providerKind === "gemini") {
      for (const part of event?.candidates?.[0]?.content?.parts || []) {
        if (!part?.functionCall && !part?.thought) text += part?.text ?? "";
      }
    } else {
      const delta = event?.choices?.[0]?.delta;
      if (typeof delta?.content === "string") text += delta.content;
      else if (Array.isArray(delta?.content)) text += textFromUnknownContent(delta.content);
      else if (typeof event?.choices?.[0]?.text === "string") text += event.choices[0].text;
    }
  }
  return stripHallucinatedTimestamps(text);
}

/**
 * 原样重放客户端组装好的请求。
 * @returns {Promise<{ ok: true, text: string } | { ok: false, error: string, retryable: boolean }>}
 */
export async function replayLlmRequest(request, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const body = typeof request.body === "string" ? request.body : JSON.stringify(request.body ?? {});
    const response = await fetch(request.url, {
      method: "POST",
      headers: request.headers || {},
      body,
      signal: controller.signal,
    });
    const raw = await response.text();
    if (!response.ok) {
      return {
        ok: false,
        error: `AI 接口返回 ${response.status}：${raw.replace(/\s+/g, " ").slice(0, 160)}`,
        retryable: response.status === 429 || response.status >= 500,
      };
    }
    const contentType = response.headers.get("content-type") || "";
    let text = "";
    if (contentType.includes("text/event-stream") || /^\s*data:/.test(raw)) {
      text = extractSseText(request.providerKind, raw);
    } else {
      let data;
      try {
        data = JSON.parse(raw);
      } catch {
        return { ok: false, error: `AI 接口返回的不是 JSON：${raw.slice(0, 120)}`, retryable: false };
      }
      text = extractResponseText(request.providerKind, data);
    }
    return { ok: true, text: text.trim() };
  } catch (error) {
    const aborted = controller.signal.aborted;
    return {
      ok: false,
      error: aborted
        ? `AI 接口 ${Math.round(timeoutMs / 1000)} 秒没有返回`
        : `连不上 AI 接口：${error instanceof Error ? error.message : String(error)}`.slice(0, 200),
      retryable: true,
    };
  } finally {
    clearTimeout(timer);
  }
}

// ── 离线来电：复用小手机既有的通话格式（仅识别开头 200 字内的严格标签） ──
const CALL_MARKERS = [
  /\[我向[^\]\r\n]{1,80}发起了语音通话\]/,
  /【我向[^】\r\n]{1,80}发起了语音通话】/,
  /\[我发起了语音通话\]/,
  /【我发起了语音通话】/,
  /【拨打电话】/,
];

export function takeCallMarker(rawText) {
  const head = rawText.slice(0, 200);
  let best = null;
  for (const pattern of CALL_MARKERS) {
    const match = pattern.exec(head);
    if (match && (!best || match.index < best.index)) best = { marker: match[0], index: match.index };
  }
  if (!best) return { deliverAsCall: false, text: rawText };
  const text = (rawText.slice(0, best.index) + rawText.slice(best.index + best.marker.length)).trim();
  return { deliverAsCall: true, text: text || "……" };
}

// 中继不执行快捷动作（那条链路在 Supabase 版里），万一模型写了标记就从正文剥掉，免得变成乱码气泡。
const SHORTCUT_MARKER_STRIP_RE = /【快捷动作[：:]\s*([^(（）)】\n]{1,60}?)\s*(?:[(（]([\s\S]{0,2000}?)[)）])?\s*】/g;

export function stripShortcutMarkers(text) {
  return text.replace(SHORTCUT_MARKER_STRIP_RE, "").replace(/\n{3,}/g, "\n\n").trim();
}

// ── 通知预览分条（lib/push-preview-split 的同款规则） ──
const RICH_MEDIA_NAMES = new Set(["红包", "转账", "照片", "位置", "表情包", "引用", "语音", "音乐"]);

function stripStateValues(text) {
  return text.replace(/\[([^[\]:：]+)[：:](\d+(?:\.\d+)?)\]/g, (match, rawName) => {
    const name = String(rawName).trim();
    if (!name || /^\d+$/.test(name) || RICH_MEDIA_NAMES.has(name)) return match;
    return "";
  });
}

function stripBracketBlock(text, tag) {
  const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return text.replace(new RegExp(`\\[${escaped}\\]([\\s\\S]*?)\\[\\/${escaped}\\]`, "g"), "");
}

function humanizeSegment(segment) {
  const marker = segment.match(/^\[([^\][：:]{1,12})[：:]([\s\S]*?)\]$/);
  if (!marker) return segment;
  const kind = marker[1];
  if (/表情包/.test(kind)) return "[表情包]";
  if (/图片|照片|图片描述/.test(kind)) return `发了一张照片: ${marker[2].slice(0, 40)}`;
  if (/语音通话/.test(kind)) return "发起了语音通话";
  if (/视频通话/.test(kind)) return "发起了视频通话";
  if (/语音/.test(kind)) return "[语音]";
  if (/红包/.test(kind)) return "[红包]";
  if (/转账/.test(kind)) return "[转账]";
  if (/位置/.test(kind)) return "[位置]";
  if (/拍一拍|拍了拍/.test(kind)) return "拍了拍你";
  return segment;
}

export function splitResponseForPushPreview(rawText) {
  let text = stripStateValues(rawText);
  text = stripBracketBlock(text, "状态栏");
  text = stripBracketBlock(text, "内心");
  text = text.replace(/\n{3,}/g, "\n\n").trim();
  return text
    .split(/\n\n+/)
    .map((segment) => humanizeSegment(segment.trim()))
    .map((segment) => segment.replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

// ── 冷场重连续发：把上一条主动消息接进上下文，下一发才知道自己已经说过什么 ──

function appendMerged(list, role, makeEntry, mergeInto) {
  const last = list[list.length - 1];
  if (last && last.role === role && mergeInto) {
    mergeInto(last);
    return;
  }
  list.push(makeEntry());
}

/**
 * 在请求快照末尾追加「角色刚发的消息 + 对方仍未回复」两轮。
 * Anthropic / Gemini 要求角色交替，同角色相邻时合并进上一条。
 * 返回新的 body（不改原对象）；结构认不出来时返回 null（续发就按原快照重放）。
 */
export function appendProactiveTurn(body, providerKind, assistantText, noteText) {
  if (!body || typeof body !== "object") return null;
  const next = JSON.parse(JSON.stringify(body));
  if (providerKind === "gemini") {
    if (!Array.isArray(next.contents)) return null;
    appendMerged(next.contents, "model",
      () => ({ role: "model", parts: [{ text: assistantText }] }),
      (last) => { last.parts = [...(Array.isArray(last.parts) ? last.parts : []), { text: assistantText }]; });
    appendMerged(next.contents, "user",
      () => ({ role: "user", parts: [{ text: noteText }] }),
      (last) => { last.parts = [...(Array.isArray(last.parts) ? last.parts : []), { text: noteText }]; });
    return next;
  }
  if (!Array.isArray(next.messages)) return null;
  if (providerKind === "anthropic") {
    const toBlocks = (content) => (Array.isArray(content) ? content : [{ type: "text", text: String(content ?? "") }]);
    appendMerged(next.messages, "assistant",
      () => ({ role: "assistant", content: [{ type: "text", text: assistantText }] }),
      (last) => { last.content = [...toBlocks(last.content), { type: "text", text: assistantText }]; });
    appendMerged(next.messages, "user",
      () => ({ role: "user", content: [{ type: "text", text: noteText }] }),
      (last) => { last.content = [...toBlocks(last.content), { type: "text", text: noteText }]; });
    return next;
  }
  next.messages.push({ role: "assistant", content: assistantText });
  next.messages.push({ role: "user", content: noteText });
  return next;
}
