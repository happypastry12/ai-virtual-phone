/**
 * 内置 App 的启动参数：从聊天卡片等地方打开 App 时，先在这里存一份
 * （比如「打开佐伯的主页 → 资料页」），App 挂载时取走。
 */
const pending = new Map<string, Record<string, string>>();

export function setAppLaunchParams(appId: string, params: Record<string, string>): void {
    pending.set(appId, params);
}

export function consumeAppLaunchParams(appId: string): Record<string, string> | null {
    const params = pending.get(appId) ?? null;
    pending.delete(appId);
    return params;
}

/** 存好参数再通知桌面打开 App。 */
export function openAppWith(appId: string, params?: Record<string, string>): void {
    if (params) setAppLaunchParams(appId, params);
    if (typeof window === "undefined") return;
    window.dispatchEvent(new CustomEvent("open-app", { detail: { appId } }));
    // App 已经开着时不会重新挂载，单独广播一次让它切过去
    window.dispatchEvent(new CustomEvent("app-launch-params", { detail: { appId } }));
}
