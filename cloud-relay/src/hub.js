// 中继的全部状态都在这一个 Durable Object（SQLite）里：预约任务、回传箱、推送订阅。
// 到点靠 DO 闹钟（alarm）精确唤醒——切后台交接的任务几乎零延迟开跑，
// 主动消息也按预约时刻准时生成，不依赖每分钟轮询。

import { DurableObject } from "cloudflare:workers";
import {
  PROVIDER_KINDS,
  appendProactiveTurn,
  replayLlmRequest,
  splitResponseForPushPreview,
  stripShortcutMarkers,
  takeCallMarker,
} from "./llm.js";
import { generateVapidKeys, sendWebPush } from "./webpush.js";

export const RELAY_VERSION = "1.0.0";
export const RELAY_CAPABILITIES = ["jobs", "outbox", "push", "run-now", "idle-context", "job-log"];

const CLIENT_JOB_KINDS = new Set(["reply_bailout", "followup", "timed_task"]);
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const MAX_BODY_CHARS = 3 * 1024 * 1024;
const MAX_CONCURRENCY = 4;
// alarm 处理器墙钟上限 15 分钟：10 分钟后不再领新任务，在跑的（AI 最长 4 分钟）留足收尾时间
const CLAIM_BUDGET_MS = 10 * MINUTE;
const LLM_TIMEOUT_MS = 4 * MINUTE;
const STALE_RUNNING_MS = 8 * MINUTE;
const DEFAULT_LEASE_MS = 90_000;
const HOUSEKEEP_INTERVAL_MS = 10 * MINUTE;
const DEFAULT_DAILY_CAP = 300;
const PUSH_PARTS_MAX = 6;
const RETRY_DELAY_MS = 30_000;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

const now = () => Date.now();
const iso = (ms) => new Date(ms).toISOString();
const dayKey = (ms) => iso(ms).slice(0, 10);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function parseTime(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function safeJson(text, fallback = null) {
  try {
    return text ? JSON.parse(text) : fallback;
  } catch {
    return fallback;
  }
}

async function readJson(request) {
  const text = await request.text();
  if (text.length > MAX_BODY_CHARS) throw new HttpError(413, "请求太大（提示词或图片过多），中继最多接收约 3MB。");
  const data = safeJson(text, undefined);
  if (data === undefined) throw new HttpError(400, "请求体不是合法的 JSON。");
  return data;
}

function shapeJob(row) {
  return {
    id: row.id,
    triggerKey: row.trigger_key,
    kind: row.kind,
    status: row.status,
    executeAt: iso(row.execute_at),
    note: row.note || "",
    attempts: row.attempts,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

function validateRequestSnapshot(request) {
  if (!request || typeof request !== "object") throw new HttpError(400, "任务缺少 request 快照。");
  let url;
  try {
    url = new URL(String(request.url || ""));
  } catch {
    throw new HttpError(400, "任务里的 AI 接口地址无效。");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new HttpError(400, "AI 接口地址必须是 http(s)。");
  if (!PROVIDER_KINDS.includes(request.providerKind)) throw new HttpError(400, `不认识的接口类型：${request.providerKind}`);
  if (request.headers != null && typeof request.headers !== "object") throw new HttpError(400, "请求头格式不对。");
  if (request.body == null) throw new HttpError(400, "任务缺少请求体。");
}

export class RelayHub extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.looping = false;
    this.wakeLoop = null;
    this.lastHousekeepAt = 0;
    this.vapidPromise = null;
    this.migrate();
  }

  migrate() {
    this.sql.exec(`create table if not exists jobs (
      id text primary key,
      trigger_key text not null,
      kind text not null,
      status text not null,
      execute_at integer not null,
      payload text,
      note text,
      attempts integer not null default 0,
      created_at integer not null,
      updated_at integer not null
    )`);
    this.sql.exec("create index if not exists jobs_due on jobs (status, execute_at)");
    this.sql.exec("create index if not exists jobs_key on jobs (trigger_key)");
    this.sql.exec(`create table if not exists outbox (
      id text primary key,
      session_id text,
      trigger_key text,
      raw_text text not null,
      meta text,
      created_at integer not null,
      consumed_at integer
    )`);
    this.sql.exec("create index if not exists outbox_pending on outbox (consumed_at, created_at)");
    this.sql.exec(`create table if not exists subs (
      endpoint text primary key,
      p256dh text not null,
      auth text not null,
      created_at integer not null,
      last_ok_at integer,
      fail_count integer not null default 0
    )`);
    this.sql.exec("create table if not exists kv (k text primary key, v text not null)");
  }

  // ── 小工具 ──────────────────────────────────────────

  kvGet(key) {
    const rows = this.sql.exec("select v from kv where k = ?", key).toArray();
    return rows.length > 0 ? rows[0].v : null;
  }

  kvSet(key, value) {
    this.sql.exec("insert into kv (k, v) values (?, ?) on conflict(k) do update set v = excluded.v", key, String(value));
  }

  /** 执行写语句，返回受影响的行数（rowsWritten 会把索引更新也算进去，不能当行数用）。 */
  run(query, ...params) {
    this.sql.exec(query, ...params).toArray();
    return Number(this.sql.exec("select changes() as n").one().n) || 0;
  }

  dailyCap() {
    const fromEnv = Number(this.env.DAILY_CAP);
    return Number.isFinite(fromEnv) && fromEnv > 0 ? Math.floor(fromEnv) : DEFAULT_DAILY_CAP;
  }

  todayGenerated() {
    return Number(this.kvGet(`gen:${dayKey(now())}`) || 0);
  }

  bumpToday() {
    const key = `gen:${dayKey(now())}`;
    this.kvSet(key, Number(this.kvGet(key) || 0) + 1);
  }

  nextPendingAt() {
    const row = this.sql.exec("select min(execute_at) as t from jobs where status = 'pending'").one();
    return row.t == null ? null : Number(row.t);
  }

  async getVapid() {
    if (!this.vapidPromise) {
      this.vapidPromise = (async () => {
        let publicKey = this.kvGet("vapid_public");
        let privateKey = this.kvGet("vapid_private");
        if (!publicKey || !privateKey) {
          const keys = await generateVapidKeys();
          // 生成是异步的：写入前再查一次，避免并发请求各生成一对
          publicKey = this.kvGet("vapid_public") || keys.publicKey;
          privateKey = this.kvGet("vapid_private") || keys.privateKey;
          this.kvSet("vapid_public", publicKey);
          this.kvSet("vapid_private", privateKey);
        }
        return { publicKey, privateKey };
      })().catch((error) => {
        this.vapidPromise = null;
        throw error;
      });
    }
    const keys = await this.vapidPromise;
    return { ...keys, subject: this.kvGet("vapid_subject") || "mailto:relay@ai-phone.local" };
  }

  // ── 调度 ────────────────────────────────────────────

  /** 任务有变动后调用：闹钟循环在跑就叫醒它，否则把闹钟拨到最早的排队任务。 */
  async kick() {
    if (this.looping) {
      this.wakeLoop?.();
      return;
    }
    await this.scheduleAlarm();
  }

  async scheduleAlarm() {
    const next = this.nextPendingAt();
    if (next == null) {
      await this.ctx.storage.deleteAlarm();
      return;
    }
    await this.ctx.storage.setAlarm(Math.max(next, now()));
  }

  claimDue(limit) {
    if (limit <= 0) return [];
    const t = now();
    const ids = this.sql
      .exec("select id from jobs where status = 'pending' and execute_at <= ? order by execute_at asc limit ?", t, limit)
      .toArray()
      .map((row) => row.id);
    const claimed = [];
    for (const id of ids) {
      const written = this.run(
        "update jobs set status = 'running', attempts = attempts + 1, note = '开始执行', updated_at = ? where id = ? and status = 'pending'",
        t,
        id,
      );
      if (written > 0) claimed.push(this.sql.exec("select * from jobs where id = ?", id).one());
    }
    return claimed;
  }

  async alarm() {
    if (this.looping) return;
    this.looping = true;
    const startedAt = now();
    const running = new Map();
    try {
      this.housekeep(false);
      for (;;) {
        const withinBudget = now() - startedAt < CLAIM_BUDGET_MS;
        if (withinBudget) {
          for (const job of this.claimDue(MAX_CONCURRENCY - running.size)) {
            const task = this.runJob(job)
              .catch((error) => this.finishJob(job.id, "failed", `执行出错：${error instanceof Error ? error.message : String(error)}`))
              .finally(() => running.delete(job.id));
            running.set(job.id, task);
          }
        }
        if (running.size === 0) break;
        let timer = null;
        const wake = new Promise((resolve) => {
          this.wakeLoop = resolve;
          const next = this.nextPendingAt();
          if (next != null && withinBudget) timer = setTimeout(resolve, Math.max(0, next - now()) + 20);
        });
        await Promise.race([...running.values(), wake]);
        this.wakeLoop = null;
        if (timer) clearTimeout(timer);
      }
    } finally {
      this.looping = false;
      this.wakeLoop = null;
      await this.scheduleAlarm();
    }
  }

  housekeep(force) {
    const t = now();
    if (!force && t - this.lastHousekeepAt < HOUSEKEEP_INTERVAL_MS) return;
    this.lastHousekeepAt = t;
    if (!this.looping) {
      // 执行到一半实例被回收（重新部署等）：重排一次，屡次中断就放弃
      this.run(
        "update jobs set status = 'pending', execute_at = ?, note = '上次执行被中断，重新排队', updated_at = ? where status = 'running' and updated_at < ? and attempts < 3",
        t, t, t - STALE_RUNNING_MS,
      );
      this.run(
        "update jobs set status = 'failed', payload = null, note = '多次执行被中断，已放弃', updated_at = ? where status = 'running' and updated_at < ?",
        t, t - STALE_RUNNING_MS,
      );
    }
    this.run("delete from jobs where status in ('done', 'failed', 'cancelled') and updated_at < ?", t - 3 * DAY);
    this.run("delete from outbox where consumed_at is not null and consumed_at < ?", t - 2 * DAY);
    this.run("delete from outbox where created_at < ?", t - 14 * DAY);
    this.run("delete from kv where k like 'gen:%' and k < ?", `gen:${dayKey(t - 7 * DAY)}`);
  }

  // ── 执行 ────────────────────────────────────────────

  setNote(id, note) {
    this.run("update jobs set note = ?, updated_at = ? where id = ? and status = 'running'", note.slice(0, 300), now(), id);
  }

  isStillRunning(id) {
    const rows = this.sql.exec("select status from jobs where id = ?", id).toArray();
    return rows.length > 0 && rows[0].status === "running";
  }

  finishJob(id, status, note) {
    this.run(
      "update jobs set status = ?, note = ?, payload = null, updated_at = ? where id = ? and status = 'running'",
      status, String(note || "").slice(0, 300), now(), id,
    );
  }

  async runJob(job) {
    const payload = safeJson(job.payload, null);
    if (!payload || typeof payload !== "object") {
      this.finishJob(job.id, "failed", "任务数据损坏");
      return;
    }

    if (job.kind === "test_push") {
      const result = await this.pushToAll([{
        type: "relay_test",
        title: "小手机 · 云端中继",
        body: "测试推送成功：关着小手机也能收到 ✅",
        tag: `relay-test-${job.id}`,
        url: "/",
      }], 600, 0);
      this.finishJob(job.id, result.sent > 0 ? "done" : "failed", result.summary);
      return;
    }

    const cap = this.dailyCap();
    if (this.todayGenerated() >= cap) {
      this.finishJob(job.id, "failed", `今天云端已生成 ${cap} 条，达到每日上限（可在 Worker 变量 DAILY_CAP 调整）`);
      return;
    }

    this.setNote(job.id, "正在请求 AI");
    const result = await replayLlmRequest(payload.request, LLM_TIMEOUT_MS);
    // 生成期间客户端撤销了任务（本地已经回完 / 被新任务取代）：结果直接丢弃，不推送
    if (!this.isStillRunning(job.id)) return;
    if (!result.ok) {
      if (result.retryable && job.attempts < 2) {
        const t = now();
        this.run(
          "update jobs set status = 'pending', execute_at = ?, note = ?, updated_at = ? where id = ? and status = 'running'",
          t + RETRY_DELAY_MS, `${result.error}（30 秒后重试）`.slice(0, 300), t, job.id,
        );
        return;
      }
      this.finishJob(job.id, "failed", result.error);
      return;
    }

    const call = takeCallMarker(stripShortcutMarkers(result.text));
    const text = call.text.trim();
    if (!text) {
      this.finishJob(job.id, "failed", "AI 返回了空内容");
      return;
    }

    const merge = payload.merge && typeof payload.merge === "object" ? payload.merge : {};
    const createdAt = now();
    this.sql.exec(
      "insert into outbox (id, session_id, trigger_key, raw_text, meta, created_at) values (?, ?, ?, ?, ?, ?)",
      `out_${crypto.randomUUID()}`,
      typeof merge.sessionId === "string" ? merge.sessionId : null,
      job.trigger_key,
      text,
      JSON.stringify({
        ...merge,
        pushGenerated: true,
        generatedAt: iso(createdAt),
        ...(call.deliverAsCall ? { deliveredAsCall: true } : {}),
      }),
      createdAt,
    );
    this.bumpToday();
    this.setNote(job.id, `已生成 ${text.length} 字，正在推送`);

    const pushed = await this.pushReply(job, payload, text, call.deliverAsCall);
    const repeatNote = this.scheduleIdleRepeat(job, payload, text);
    this.finishJob(job.id, "done", `已生成 ${text.length} 字 · ${pushed.summary}${repeatNote}`);
  }

  async pushReply(job, payload, text, deliverAsCall) {
    const title = String(payload.notify?.title || "小手机").slice(0, 40);
    const sessionId = typeof payload.merge?.sessionId === "string" ? payload.merge.sessionId : "";
    const url = deliverAsCall && sessionId
      ? `/?ring=${encodeURIComponent(sessionId)}&rt=${now()}`
      : (typeof payload.notify?.url === "string" && payload.notify.url.startsWith("/") ? payload.notify.url : "/");
    let parts = deliverAsCall ? ["来电话了…"] : splitResponseForPushPreview(text).slice(0, PUSH_PARTS_MAX);
    if (parts.length === 0) parts = ["发来一条消息"];
    const messages = parts.map((part, index) => ({
      type: deliverAsCall ? "incoming_call" : "chat_outbox",
      title: deliverAsCall ? `📞 ${title}` : title,
      body: part.slice(0, 80),
      tag: `${job.id}-${index}`,
      url,
      sessionId,
      ...(deliverAsCall ? { callTs: now() } : {}),
    }));
    return this.pushToAll(messages, DAY / 1000, 500);
  }

  async pushToAll(messages, ttlSeconds, gapMs) {
    const subs = this.sql
      .exec("select endpoint, p256dh, auth from subs")
      .toArray()
      .filter((sub) => this.isPushEndpointAllowed(sub.endpoint));
    if (subs.length === 0) return { sent: 0, summary: "没有设备订阅推送（消息已存好，打开小手机就能收到）" };
    const vapid = await this.getVapid();
    let sent = 0;
    const errors = [];
    const dead = new Set();
    for (let index = 0; index < messages.length; index += 1) {
      if (index > 0 && gapMs > 0) await sleep(gapMs);
      const body = JSON.stringify(messages[index]);
      for (const sub of subs) {
        if (dead.has(sub.endpoint)) continue;
        try {
          const status = await sendWebPush(sub, body, vapid, ttlSeconds);
          if (status === 404 || status === 410) {
            dead.add(sub.endpoint);
            this.run("delete from subs where endpoint = ?", sub.endpoint);
            errors.push("有一台设备的订阅已失效，已移除（到小手机里重新开一次推送）");
          } else if (status >= 400) {
            errors.push(`推送服务返回 ${status}`);
            this.run("update subs set fail_count = fail_count + 1 where endpoint = ?", sub.endpoint);
          } else {
            sent += 1;
            this.run("update subs set last_ok_at = ?, fail_count = 0 where endpoint = ?", now(), sub.endpoint);
          }
        } catch (error) {
          errors.push(`推送出错：${(error instanceof Error ? error.message : String(error)).slice(0, 80)}`);
        }
      }
    }
    const summary = sent > 0
      ? `推送 ${sent} 条${errors.length ? `（${errors[0]}）` : ""}`
      : `推送没有送达：${errors[0] || "未知原因"}`;
    return { sent, summary };
  }

  /** 冷场重连的下一发：把刚发的这条接进上下文，按间隔（避开安静时段）排下一单。 */
  scheduleIdleRepeat(job, payload, text) {
    const repeat = payload.merge?.idleRepeat;
    const remaining = Number(repeat?.remaining);
    const intervalMs = Number(repeat?.intervalMs);
    if (!(remaining > 0) || !(intervalMs > 0)) return "";

    const t = now();
    let nextFire = t + intervalMs;
    const quiet = repeat.quietWin;
    if (quiet && Number.isFinite(quiet.startMin) && Number.isFinite(quiet.endMin) && Number.isFinite(quiet.tzOffsetMin)) {
      const localMinutes = (((Math.floor(nextFire / MINUTE) + quiet.tzOffsetMin) % 1440) + 1440) % 1440;
      const inQuiet = quiet.startMin < quiet.endMin
        ? localMinutes >= quiet.startMin && localMinutes < quiet.endMin
        : localMinutes >= quiet.startMin || localMinutes < quiet.endMin;
      if (inQuiet) nextFire += ((quiet.endMin - localMinutes + 1440) % 1440) * MINUTE;
    }

    const minutes = Math.max(1, Math.round((nextFire - t) / MINUTE));
    const note = `（系统提示：对方还没有回复你。距离你上一条主动发出的消息已经过去约${minutes}分钟。如果你还想找TA，就自然地接着说，别重复刚才的话。）`;
    const nextBody = appendProactiveTurn(payload.request.body, payload.request.providerKind, text, note);
    const nextPayload = {
      ...payload,
      request: { ...payload.request, body: nextBody ?? payload.request.body },
      merge: {
        ...payload.merge,
        armAt: iso(nextFire),
        idleReconnect: { ...(payload.merge.idleReconnect || {}), firedAt: nextFire },
        idleRepeat: remaining - 1 > 0 ? { ...repeat, remaining: remaining - 1 } : undefined,
      },
    };
    this.sql.exec(
      "insert into jobs (id, trigger_key, kind, status, execute_at, payload, note, attempts, created_at, updated_at) values (?, ?, 'timed_task', 'pending', ?, ?, ?, 0, ?, ?)",
      `job_${crypto.randomUUID()}`,
      `${job.trigger_key}+`,
      nextFire + 15_000,
      JSON.stringify(nextPayload),
      "冷场重连续发",
      t,
      t,
    );
    return ` · 约 ${minutes} 分钟后若还没回复会再找你`;
  }

  // ── HTTP 接口（由入口 Worker 校验密钥后转发进来） ─────────

  async fetch(request) {
    const url = new URL(request.url);
    const action = (url.searchParams.get("action") || "").toLowerCase();
    const method = request.method.toUpperCase();
    try {
      if (action === "health") return json(await this.health());
      if (action === "public-key" && method === "GET") {
        const vapid = await this.getVapid();
        return json({ ok: true, publicKey: vapid.publicKey });
      }
      if (action === "status" && method === "GET") {
        const count = this.sql.exec("select count(*) as n from subs").one().n;
        return json({ ok: true, subscribed: count > 0, subscriptions: count });
      }
      if (action === "subscribe" && method === "POST") {
        return json(this.subscribe(await readJson(request), request.headers.get("x-ai-phone-origin") || ""));
      }
      if (action === "subscribe" && method === "DELETE") {
        const body = await readJson(request);
        const removed = this.run("delete from subs where endpoint = ?", String(body?.endpoint || ""));
        return json({ ok: true, removed });
      }
      if (action === "jobs") {
        if (method === "GET") return json(this.listJobs(url.searchParams));
        if (method === "POST") {
          const result = this.postJob(await readJson(request));
          await this.kick();
          return json(result);
        }
        if (method === "PATCH") {
          const body = await readJson(request);
          const result = this.patchJob(String(body?.triggerKey || ""), body?.runNow === true, Number(body?.leaseMs));
          await this.kick();
          return json(result);
        }
        if (method === "DELETE") {
          const result = this.deleteJobs(await readJson(request));
          await this.kick();
          return json(result);
        }
      }
      if (action === "outbox") {
        if (method === "GET") return json(this.readOutbox());
        if (method === "POST") return json(this.ackOutbox(await readJson(request)));
      }
      if (action === "test" && method === "POST") {
        const result = this.scheduleTestPush();
        if (result.ok) await this.kick();
        return json(result, result.ok ? 200 : 409);
      }
      return json({ ok: false, error: `中继不支持这个操作：${action || "（空）"} ${method}`, code: "unsupported" }, 404);
    } catch (error) {
      if (error instanceof HttpError) return json({ ok: false, error: error.message }, error.status);
      return json({ ok: false, error: `中继内部错误：${error instanceof Error ? error.message : String(error)}`.slice(0, 300) }, 500);
    }
  }

  async health() {
    const counts = this.sql
      .exec("select status, count(*) as n from jobs where status in ('pending', 'running') group by status")
      .toArray();
    const byStatus = Object.fromEntries(counts.map((row) => [row.status, row.n]));
    return {
      ok: true,
      service: "ai-phone-relay",
      version: RELAY_VERSION,
      authed: true,
      capabilities: RELAY_CAPABILITIES,
      stats: {
        pending: byStatus.pending || 0,
        running: byStatus.running || 0,
        todayGenerated: this.todayGenerated(),
        dailyCap: this.dailyCap(),
        subscriptions: this.sql.exec("select count(*) as n from subs").one().n,
        unreadOutbox: this.sql.exec("select count(*) as n from outbox where consumed_at is null").one().n,
      },
      serverTime: iso(now()),
    };
  }

  /** 推送地址必须是 https；本地联调（DEV_ALLOW_HTTP_PUSH=1）才放行 http://127.0.0.1。 */
  isPushEndpointAllowed(endpoint) {
    if (/^https:\/\//.test(endpoint)) return true;
    return this.env.DEV_ALLOW_HTTP_PUSH === "1" && /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(endpoint);
  }

  subscribe(body, origin) {
    const endpoint = String(body?.endpoint || "");
    const p256dh = String(body?.keys?.p256dh || "");
    const auth = String(body?.keys?.auth || "");
    if (!this.isPushEndpointAllowed(endpoint) || !p256dh || !auth) throw new HttpError(400, "推送订阅数据不完整。");
    this.sql.exec(
      `insert into subs (endpoint, p256dh, auth, created_at, fail_count) values (?, ?, ?, ?, 0)
       on conflict(endpoint) do update set p256dh = excluded.p256dh, auth = excluded.auth, fail_count = 0`,
      endpoint, p256dh, auth, now(),
    );
    // VAPID 的 sub 需要是 https: 或 mailto:；用小手机所在的站点地址（Apple 推送对此较严格）
    if (/^https:\/\/[^/\s]+$/.test(origin)) this.kvSet("vapid_subject", origin);
    return { ok: true };
  }

  listJobs(params) {
    const columns = "id, trigger_key, kind, status, execute_at, note, attempts, created_at, updated_at";
    const triggerKey = params.get("triggerKey");
    if (triggerKey) {
      const rows = this.sql
        .exec(`select ${columns} from jobs where trigger_key = ? order by created_at desc limit 1`, triggerKey)
        .toArray();
      return { ok: true, job: rows.length > 0 ? shapeJob(rows[0]) : null };
    }
    const limit = Math.min(100, Math.max(1, Number(params.get("limit")) || 30));
    const rows = this.sql.exec(`select ${columns} from jobs order by updated_at desc limit ?`, limit).toArray();
    return { ok: true, jobs: rows.map(shapeJob) };
  }

  postJob(body) {
    const triggerKey = String(body?.triggerKey || "").trim();
    if (!triggerKey || triggerKey.length > 200) throw new HttpError(400, "triggerKey 无效。");
    const kind = String(body?.kind || "");
    if (!CLIENT_JOB_KINDS.has(kind)) throw new HttpError(400, `中继不支持这类任务：${kind || "（空）"}`);
    const payload = body?.payload;
    if (!payload || typeof payload !== "object") throw new HttpError(400, "任务缺少 payload。");
    validateRequestSnapshot(payload.request);

    const t = now();
    const requested = parseTime(body.executeAt) ?? t;
    const executeAt = Math.min(Math.max(requested, t), t + 31 * DAY);
    // 同名任务以最新一次为准：排队的直接替换，正在跑的标记取代（跑完结果丢弃）
    this.run(
      "update jobs set status = 'cancelled', payload = null, note = '被新的同名任务取代', updated_at = ? where trigger_key = ? and status = 'running'",
      t, triggerKey,
    );
    this.run("delete from jobs where trigger_key = ? and status = 'pending'", triggerKey);
    const id = `job_${crypto.randomUUID()}`;
    this.sql.exec(
      "insert into jobs (id, trigger_key, kind, status, execute_at, payload, note, attempts, created_at, updated_at) values (?, ?, ?, 'pending', ?, ?, '已预约', 0, ?, ?)",
      id, triggerKey, kind, executeAt, JSON.stringify(payload), t, t,
    );
    return { ok: true, id, executeAt: iso(executeAt) };
  }

  /** 续约（客户端还在本地生成）或立即接管（客户端切到后台）。只动排队中的任务。 */
  patchJob(triggerKey, runNow, leaseMs) {
    if (!triggerKey) throw new HttpError(400, "缺少 triggerKey。");
    const t = now();
    const lease = Number.isFinite(leaseMs) ? Math.min(Math.max(leaseMs, 10_000), 10 * MINUTE) : DEFAULT_LEASE_MS;
    const updated = this.run(
      "update jobs set execute_at = ?, note = ?, updated_at = ? where trigger_key = ? and status = 'pending'",
      runNow ? t : t + lease,
      runNow ? "小手机切到后台，云端立即接管" : "小手机还在本地生成，续约",
      t,
      triggerKey,
    );
    const latest = this.sql
      .exec("select status from jobs where trigger_key = ? order by created_at desc limit 1", triggerKey)
      .toArray();
    return { ok: true, updated, state: latest.length > 0 ? latest[0].status : null };
  }

  async runNow(triggerKey) {
    const key = String(triggerKey || "").trim();
    if (!key) return { ok: false, error: "缺少 triggerKey" };
    const result = this.patchJob(key, true, NaN);
    await this.kick();
    return result;
  }

  deleteJobs(body) {
    const t = now();
    const triggerKey = typeof body?.triggerKey === "string" ? body.triggerKey : "";
    const prefix = typeof body?.triggerPrefix === "string" ? body.triggerPrefix : "";
    const exclude = typeof body?.excludeKey === "string" ? body.excludeKey : "";
    if (triggerKey) {
      const deleted = this.run("delete from jobs where trigger_key = ? and status = 'pending'", triggerKey);
      const cancelled = this.run(
        "update jobs set status = 'cancelled', payload = null, note = '已撤销（小手机本地处理了）', updated_at = ? where trigger_key = ? and status = 'running'",
        t, triggerKey,
      );
      return { ok: true, deleted, cancelled };
    }
    if (prefix) {
      const deleted = this.run(
        "delete from jobs where status = 'pending' and substr(trigger_key, 1, ?) = ? and trigger_key != ?",
        prefix.length, prefix, exclude,
      );
      const cancelled = this.run(
        "update jobs set status = 'cancelled', payload = null, note = '已撤销', updated_at = ? where status = 'running' and substr(trigger_key, 1, ?) = ? and trigger_key != ?",
        t, prefix.length, prefix, exclude,
      );
      return { ok: true, deleted, cancelled };
    }
    throw new HttpError(400, "需要 triggerKey 或 triggerPrefix。");
  }

  readOutbox() {
    const rows = this.sql
      .exec("select id, session_id, trigger_key, raw_text, meta, created_at from outbox where consumed_at is null order by created_at asc limit 20")
      .toArray();
    return {
      ok: true,
      entries: rows.map((row) => ({
        id: row.id,
        session_id: row.session_id,
        trigger_key: row.trigger_key,
        raw_text: row.raw_text,
        meta: safeJson(row.meta, null),
        created_at: iso(row.created_at),
      })),
    };
  }

  ackOutbox(body) {
    const ids = Array.isArray(body?.ids) ? body.ids.filter((id) => typeof id === "string" && id).slice(0, 200) : [];
    let acked = 0;
    const t = now();
    for (let offset = 0; offset < ids.length; offset += 50) {
      const chunk = ids.slice(offset, offset + 50);
      acked += this.run(
        `update outbox set consumed_at = ? where consumed_at is null and id in (${chunk.map(() => "?").join(", ")})`,
        t, ...chunk,
      );
    }
    return { ok: true, acked };
  }

  scheduleTestPush() {
    const count = this.sql.exec("select count(*) as n from subs").one().n;
    if (count === 0) return { ok: false, error: "还没有设备订阅这个中继的推送：先在小手机里打开「离线推送」开关。" };
    const t = now();
    this.sql.exec(
      "insert into jobs (id, trigger_key, kind, status, execute_at, payload, note, attempts, created_at, updated_at) values (?, ?, 'test_push', 'pending', ?, '{}', '测试推送', 0, ?, ?)",
      `job_${crypto.randomUUID()}`, `test:${t}`, t + 6_000, t, t,
    );
    return { ok: true, subscriptions: count };
  }

  /** 入口 Worker 的定时器调用（每 10 分钟）：清理 + 确认闹钟没丢。 */
  async tick() {
    this.housekeep(true);
    if (!this.looping) await this.scheduleAlarm();
    return { ok: true };
  }
}
