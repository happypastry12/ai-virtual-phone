"use client";

// 离线推送 → Cloudflare 中继：部署引导、连接测试、启用开关、本设备推送、最近任务。

import { useCallback, useEffect, useState, type CSSProperties } from "react";
import { Check, CloudCog, Copy, ExternalLink, KeyRound, Link2, Loader2, RefreshCw, Rocket, Satellite, type LucideIcon } from "lucide-react";
import { PageShell } from "@/components/ui/page-shell";
import { Input, Toggle } from "@/components/ui/form";
import { BINDING_ACCENTS } from "@/lib/ui-accent-colors";
import {
    describeRelayTriggerKey,
    generateRelaySecret,
    listRelayJobs,
    loadCloudRelayConfig,
    normalizeRelayUrl,
    probeCloudRelay,
    RELAY_DEPLOY_URL,
    saveCloudRelayConfig,
    type RelayHealth,
    type RelayJobSummary,
} from "@/lib/cloud-relay";
import { getOfflineJobBackend, migrateOfflineJobs } from "@/lib/push-bailout-client";
import { disableRelayPush, enableOfflinePush, getOfflinePushState, sendTestOfflinePush, type OfflinePushState } from "@/lib/push-client";

function RelayIcon({ icon: Icon, color }: { icon: LucideIcon; color: string }) {
    return (
        <span className="chat-info-icon" style={{ "--icon-color": color } as CSSProperties}>
            <Icon size={22} strokeWidth={1.75} />
        </span>
    );
}

const STATUS_LABEL: Record<RelayJobSummary["status"], string> = {
    pending: "排队中",
    running: "生成中",
    done: "已完成",
    failed: "失败",
    cancelled: "已撤销",
};

function formatJobTime(job: RelayJobSummary): string {
    const at = new Date(job.status === "pending" ? job.executeAt : job.updatedAt);
    if (Number.isNaN(at.getTime())) return "";
    const time = at.toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
    return job.status === "pending" ? `${time} 执行` : time;
}

function maskSecret(secret: string): string {
    if (secret.length <= 10) return secret;
    return `${secret.slice(0, 6)}••••••${secret.slice(-4)}`;
}

export function CloudRelaySettingsPage({ onBack }: { onBack: () => void }) {
    const [config, setConfig] = useState(() => loadCloudRelayConfig());
    const [urlDraft, setUrlDraft] = useState(() => loadCloudRelayConfig().url);
    const [secretDraft, setSecretDraft] = useState(() => loadCloudRelayConfig().secret);
    const [health, setHealth] = useState<RelayHealth | null>(null);
    const [testing, setTesting] = useState(false);
    const [toggling, setToggling] = useState(false);
    const [hint, setHint] = useState("");
    const [copied, setCopied] = useState(false);
    const [pushState, setPushState] = useState<OfflinePushState>("off");
    const [pushBusy, setPushBusy] = useState(false);
    const [pushHint, setPushHint] = useState("");
    const [jobs, setJobs] = useState<RelayJobSummary[] | null>(null);
    const [jobsError, setJobsError] = useState("");
    const [jobsLoading, setJobsLoading] = useState(false);

    // 第一次进来就备好一串密钥：部署页要先填它
    useEffect(() => {
        if (loadCloudRelayConfig().secret) return;
        const secret = generateRelaySecret();
        setConfig(saveCloudRelayConfig({ secret }));
        setSecretDraft(secret);
    }, []);

    const refreshPushState = useCallback(() => {
        void getOfflinePushState().then(setPushState);
    }, []);

    const refreshJobs = useCallback(async () => {
        setJobsLoading(true);
        setJobsError("");
        try {
            setJobs(await listRelayJobs(15));
        } catch (error) {
            setJobsError(error instanceof Error ? error.message : String(error));
        } finally {
            setJobsLoading(false);
        }
    }, []);

    useEffect(() => {
        if (!config.enabled) return;
        refreshPushState();
        void refreshJobs();
        void probeCloudRelay(config.url, config.secret).then(setHealth);
        // 只在进页面 / 启用状态变化时刷新
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [config.enabled]);

    const draftMatchesSaved = normalizeRelayUrl(urlDraft) === config.url && secretDraft.trim() === config.secret;
    const verified = Boolean(config.verifiedAt) && draftMatchesSaved;

    const copySecret = async () => {
        const secret = secretDraft.trim();
        if (!secret) return;
        try {
            await navigator.clipboard.writeText(secret);
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1600);
        } catch {
            setHint("复制失败：长按下面的密钥输入框手动复制。");
        }
    };

    const regenerateSecret = () => {
        const secret = generateRelaySecret();
        setSecretDraft(secret);
        setConfig(saveCloudRelayConfig({ secret, verifiedAt: undefined }));
        setHealth(null);
        setHint("已换了一串新密钥。部署页的 RELAY_SECRET 要填这一串。");
    };

    const runTest = async () => {
        if (testing) return;
        setTesting(true);
        setHint("");
        setHealth(null);
        try {
            const result = await probeCloudRelay(urlDraft, secretDraft);
            setHealth(result);
            if (result.ok) {
                setConfig(saveCloudRelayConfig({
                    url: urlDraft,
                    secret: secretDraft,
                    verifiedAt: Date.now(),
                    version: result.version,
                }));
                setUrlDraft(normalizeRelayUrl(urlDraft));
            }
        } finally {
            setTesting(false);
        }
    };

    const toggleRelay = async (enabled: boolean) => {
        if (toggling) return;
        if (enabled && !verified) {
            setHint("先点「测试连接」，连通了再启用。");
            return;
        }
        setToggling(true);
        setHint(enabled ? "正在启用，并把已预约的离线任务搬到中继…" : "正在停用…");
        const previous = getOfflineJobBackend();
        try {
            if (!enabled) await disableRelayPush().catch(() => undefined);
            const next = saveCloudRelayConfig({ enabled });
            setConfig(next);
            await migrateOfflineJobs(previous);
            if (enabled && typeof Notification !== "undefined" && Notification.permission === "granted") {
                const result = await enableOfflinePush();
                setPushHint(result.ok ? "本设备已订阅中继推送。" : (result.error || ""));
            }
            refreshPushState();
            setHint(enabled
                ? "已启用：切后台时正在写的回复会立刻交给云端，关着小手机也会按时主动发消息。"
                : "已停用：离线任务回到原来的方式。");
            if (enabled) void refreshJobs();
        } catch (error) {
            setHint(error instanceof Error ? error.message : String(error));
        } finally {
            setToggling(false);
        }
    };

    const togglePush = async (on: boolean) => {
        if (pushBusy) return;
        setPushBusy(true);
        setPushHint(on ? "正在开启…" : "");
        try {
            if (on) {
                const result = await enableOfflinePush();
                setPushHint(result.ok ? "已开启。点「测试」后把小手机切到后台，约 6 秒后会收到一条推送。" : (result.error || "开启失败。"));
            } else {
                await disableRelayPush();
                setPushHint("已关闭本设备的中继推送。消息照样会在云端生成，打开小手机就能看到。");
            }
        } finally {
            setPushBusy(false);
            refreshPushState();
        }
    };

    const testPush = async () => {
        if (pushBusy) return;
        setPushBusy(true);
        setPushHint("已安排测试推送：现在就把小手机切到后台，约 6 秒后送达。");
        try {
            const result = await sendTestOfflinePush();
            if (!result.ok) setPushHint(result.error || "测试推送没有安排上。");
            else window.setTimeout(() => void refreshJobs(), 9000);
        } finally {
            setPushBusy(false);
        }
    };

    const stats = health?.ok ? health.stats : undefined;

    return (
        <PageShell title="Cloudflare 中继" onBack={onBack} className="absolute inset-0 z-[100]">
            <div className="page-menu profile-settings-menu cloud-relay-page">
                <p className="menu-group-desc mx-2">它能做什么</p>
                <div className="menu-group">
                    <div className="menu-item cloud-relay-intro">
                        <RelayIcon icon={CloudCog} color={BINDING_ACCENTS.api} />
                        <div className="menu-label-group">
                            <span className="menu-label">把 AI 生成搬到一直在线的云端</span>
                            <span className="menu-desc">切到别的 App 时，正在写的回复立刻交给云端写完；关着小手机，追问、冷场重连、定时主动消息也照样按时发来。中继跑在你自己的 Cloudflare 账号里，免费额度足够个人用。</span>
                        </div>
                    </div>
                </div>

                <p className="menu-group-desc mx-2">① 部署（只需一次）</p>
                <div className="menu-group">
                    <div className="menu-item cloud-relay-stack">
                        <div className="flex items-start gap-3">
                            <RelayIcon icon={KeyRound} color={BINDING_ACCENTS.memory} />
                            <div className="menu-label-group">
                                <span className="menu-label">先复制中继密钥</span>
                                <span className="menu-desc">部署页会让你填 RELAY_SECRET，粘贴这一串</span>
                            </div>
                        </div>
                        <div className="cloud-relay-secret-row">
                            <code className="cloud-relay-secret">{maskSecret(secretDraft.trim()) || "（空）"}</code>
                            <button type="button" className="ui-btn ui-btn-outline cloud-relay-small-btn" onClick={() => void copySecret()}>
                                {copied ? <Check size={14} /> : <Copy size={14} />} {copied ? "已复制" : "复制"}
                            </button>
                            {!config.enabled && (
                                <button type="button" className="ui-btn ui-btn-ghost cloud-relay-small-btn" onClick={regenerateSecret}>
                                    换一个
                                </button>
                            )}
                        </div>
                    </div>
                    <div className="menu-item cloud-relay-stack">
                        <div className="flex items-start gap-3">
                            <RelayIcon icon={Rocket} color={BINDING_ACCENTS.preset} />
                            <div className="menu-label-group">
                                <span className="menu-label">一键部署到 Cloudflare</span>
                                <span className="menu-desc">登录 Cloudflare（没有账号就免费注册）→ 按提示连接 GitHub → 在 RELAY_SECRET 里粘贴密钥 → 部署。完成后会得到一个 …workers.dev 的网址。</span>
                            </div>
                        </div>
                        <a
                            className="ui-btn ui-btn-primary cloud-relay-deploy-btn"
                            href={RELAY_DEPLOY_URL}
                            target="_blank"
                            rel="noreferrer"
                        >
                            <ExternalLink size={15} /> 打开一键部署
                        </a>
                    </div>
                </div>

                <p className="menu-group-desc mx-2">② 连接</p>
                <div className="menu-group">
                    <div className="menu-item cloud-relay-stack">
                        <div className="flex items-start gap-3">
                            <RelayIcon icon={Link2} color={BINDING_ACCENTS.api} />
                            <div className="menu-label-group">
                                <span className="menu-label">中继地址</span>
                                <span className="menu-desc">部署完成页上的网址，或 Cloudflare 面板 → 这个 Worker → 域名</span>
                            </div>
                        </div>
                        <Input
                            value={urlDraft}
                            onChange={event => setUrlDraft(event.target.value)}
                            placeholder="https://ai-phone-relay.你的名字.workers.dev"
                            autoCapitalize="off"
                            autoCorrect="off"
                            spellCheck={false}
                            inputMode="url"
                        />
                        <Input
                            value={secretDraft}
                            onChange={event => setSecretDraft(event.target.value)}
                            placeholder="中继密钥（RELAY_SECRET）"
                            type="password"
                            autoCapitalize="off"
                            autoCorrect="off"
                            spellCheck={false}
                        />
                        <div className="cloud-relay-test-row">
                            <button type="button" className="ui-btn ui-btn-outline cloud-relay-small-btn" disabled={testing} onClick={() => void runTest()}>
                                {testing ? <Loader2 size={14} className="animate-spin" /> : <Satellite size={14} />} 测试连接
                            </button>
                            {health && (
                                <span className={`cloud-relay-result ${health.ok ? "is-ok" : "is-error"}`}>
                                    {health.ok ? `已连接 · 中继 v${health.version}` : health.error}
                                </span>
                            )}
                            {!health && verified && (
                                <span className="cloud-relay-result is-ok">上次测试已连通{config.version ? ` · v${config.version}` : ""}</span>
                            )}
                        </div>
                    </div>
                </div>

                <p className="menu-group-desc mx-2">③ 启用</p>
                <div className="menu-group">
                    <div className="menu-item">
                        <RelayIcon icon={CloudCog} color={BINDING_ACCENTS.voice} />
                        <div className="menu-label-group">
                            <span className="menu-label">使用云端中继</span>
                            <span className="menu-desc">打开后聊天的离线任务都由中继执行；原来排在 Supabase 的会自动撤掉</span>
                        </div>
                        {toggling
                            ? <Loader2 size={18} className="animate-spin shrink-0" />
                            : <Toggle checked={config.enabled} disabled={!config.enabled && !verified} onChange={value => void toggleRelay(value)} />}
                    </div>
                    {config.enabled && (
                        <div className="menu-item">
                            <RelayIcon icon={Satellite} color={BINDING_ACCENTS.api} />
                            <div className="menu-label-group">
                                <span className="menu-label">本设备推送</span>
                                <span className="menu-desc">iPhone 要从主屏幕图标打开小手机再开启。不开也照样生成，只是要打开小手机才看得到</span>
                            </div>
                            <div className="menu-right flex items-center gap-2">
                                {pushState === "on" && (
                                    <button type="button" className="ui-btn ui-btn-outline py-1 px-2 ts-11" style={{ whiteSpace: "nowrap" }} disabled={pushBusy} onClick={() => void testPush()}>测试</button>
                                )}
                                <Toggle
                                    checked={pushState === "on"}
                                    disabled={pushBusy || pushState === "unsupported"}
                                    onChange={value => void togglePush(value)}
                                />
                            </div>
                        </div>
                    )}
                </div>
                {(hint || pushHint) && (
                    <p className="menu-group-desc mx-2 cloud-relay-hint">{[hint, pushHint].filter(Boolean).join(" ")}</p>
                )}

                {config.enabled && (
                    <>
                        <div className="cloud-relay-section-head mx-2">
                            <p className="menu-group-desc">最近的云端任务</p>
                            <button type="button" className="cloud-relay-refresh" onClick={() => { void refreshJobs(); void probeCloudRelay(config.url, config.secret).then(setHealth); }} aria-label="刷新">
                                <RefreshCw size={14} className={jobsLoading ? "animate-spin" : undefined} />
                            </button>
                        </div>
                        <div className="menu-group">
                            {stats && (
                                <div className="menu-item cloud-relay-stats">
                                    <span>今天云端生成 <b>{stats.todayGenerated}</b> / {stats.dailyCap}</span>
                                    <span>排队 <b>{stats.pending}</b></span>
                                    <span>推送设备 <b>{stats.subscriptions}</b></span>
                                </div>
                            )}
                            {jobsError && <div className="menu-item"><span className="menu-desc">{jobsError}</span></div>}
                            {jobs && jobs.length === 0 && !jobsError && (
                                <div className="menu-item"><span className="menu-desc">还没有任务。聊天时切到后台、或者等定时主动消息到点，就会出现在这里。</span></div>
                            )}
                            {jobs?.map(job => (
                                <div key={job.id} className="menu-item cloud-relay-job">
                                    <div className="cloud-relay-job-head">
                                        <span className="menu-label">{describeRelayTriggerKey(job.triggerKey)}</span>
                                        <span className={`cloud-relay-status is-${job.status}`}>{STATUS_LABEL[job.status] ?? job.status}</span>
                                        <span className="cloud-relay-job-time">{formatJobTime(job)}</span>
                                    </div>
                                    {job.note && <span className="menu-desc">{job.note}</span>}
                                </div>
                            ))}
                        </div>
                    </>
                )}

                <p className="menu-group-desc mx-2">小贴士</p>
                <div className="menu-group">
                    <div className="menu-item cloud-relay-tips">
                        <span className="menu-desc">· 网络打不开 *.workers.dev 时（测试连接失败，或收到推送点进来却没有消息），到 Cloudflare 面板给这个 Worker 绑定一个自己的域名，再把上面的地址换成新域名。</span>
                        <span className="menu-desc">· 免费档每天 10 万次请求，个人用绰绰有余；云端每天最多生成 300 条，可以在 Worker 的变量里加 DAILY_CAP 调整。</span>
                        <span className="menu-desc">· 现实桥、屏幕速聊、快捷动作、微信接入仍然走「部署到我的 Supabase」，两者可以同时开。</span>
                    </div>
                </div>
            </div>
        </PageShell>
    );
}
