# 小手机 · 云端中继（Cloudflare）

把「调用 AI 生成」交给一个一直在线的云端：

- **切后台不再丢回复**：iPhone 切到别的 App 时，系统会冻结小手机、掐断正在进行的请求。中继会在你切走的那一刻接手，把这条回复写完，你回来时它已经在聊天里了，还会推送通知。
- **关着小手机也会主动发消息**：追问、冷场重连、定时主动消息、经期关怀都预约在中继上，到点准时生成并推送，不用开着网站。
- **数据在你自己手里**：中继部署在你自己的 Cloudflare 账号里，聊天快照和 API Key 只经过你自己的 Worker。

免费档就够个人使用：每天 10 万次请求；中继用的 Durable Object（SQLite）在免费档可用，部署时会自动创建。

---

## 一键部署

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/happypastry12/ai-virtual-phone/tree/main/cloud-relay)

1. 打开小手机：**聊天 → 主页 → 离线推送与定时消息 → Cloudflare 中继 → 去设置**，先点「复制」拿到一串中继密钥。
2. 点上面的 **Deploy to Cloudflare**，用 Cloudflare 账号登录（没有就免费注册），按提示连接 GitHub。
3. 部署页里 **RELAY_SECRET** 粘贴刚才复制的密钥，其余保持默认，点部署。
4. 部署完成后复制 Worker 的网址（形如 `https://ai-phone-relay.你的名字.workers.dev`），回到小手机填进「中继地址」，点 **测试连接**。
5. 显示「已连接」后打开 **使用云端中继**，再打开 **本设备推送**（iPhone 要从主屏幕图标打开小手机）。可以点「测试」，把小手机切到后台，约 6 秒后会收到一条推送。

> 用浏览器直接打开 Worker 网址，看到「中继已经在运行」就说明部署成功了。

### 打不开 `*.workers.dev` 怎么办

有些网络访问不了 `*.workers.dev`。表现是小手机里「测试连接」失败，或者收到推送、点进来却没有消息（推送是 Cloudflare 发给 Apple/Google 的，不经过你的网络；但拉取消息正文要直连中继）。

解决办法：在 Cloudflare 面板 → 这个 Worker → **设置 → 域和路由**，给它绑定一个你自己的域名，再把小手机里的「中继地址」换成这个域名。

---

## 手动部署（命令行）

```bash
cd cloud-relay
npm install
npx wrangler login
npx wrangler secret put RELAY_SECRET   # 粘贴中继密钥
npx wrangler deploy
```

本地调试：`npx wrangler dev --var RELAY_SECRET:随便一串`。

---

## 它是怎么工作的

- 小手机在本地生成回复的同时，把同一份请求快照预约到中继（90 秒租约，本地每 30 秒续约）。本地正常写完就撤销预约。
- 切到后台的瞬间，小手机用 `sendBeacon` 通知中继「立刻接管」。中继用 Durable Object 闹钟马上开跑，写完存进回传箱并推送。如果本地其实也写完了（比如电脑浏览器切了标签页），云端那份会被撤销、不推送。
- 主动类任务（追问、冷场重连、定时唤醒、经期关怀）预约在中继上，到点由闹钟精确唤醒。冷场重连的续发会把上一条主动消息接进上下文，下一条不会重复。
- 打开小手机时从回传箱拉回消息，按云端**实际生成的时间**落进聊天记录，再确认删除。

| 文件 | 内容 |
| --- | --- |
| `src/worker.js` | 入口：CORS、校验 `RELAY_SECRET`、转发给 Durable Object；每 10 分钟的看门狗 |
| `src/hub.js` | Durable Object：任务表 / 回传箱 / 推送订阅（SQLite），闹钟调度与执行 |
| `src/llm.js` | 重放 AI 请求（OpenAI 兼容 / Anthropic / Gemini），提取正文、通知预览分条 |
| `src/webpush.js` | Web Push（VAPID + aes128gcm），只用 WebCrypto，VAPID 密钥首次使用时自动生成 |

### 接口

除健康检查外都要带请求头 `x-ai-phone-service-key: <RELAY_SECRET>`（或 `Authorization: Bearer …`）。

| 动作 | 说明 |
| --- | --- |
| `GET ?action=health` | 不带密钥只返回是否在运行；带密钥额外返回版本、任务统计 |
| `GET ?action=public-key` | VAPID 公钥 |
| `POST/DELETE ?action=subscribe` | 保存 / 删除推送订阅 |
| `GET ?action=status` | 是否有设备订阅 |
| `POST/PATCH/DELETE ?action=jobs` | 预约（同名替换）/ 续约或 `runNow` 立即执行 / 撤销（`triggerKey` 或 `triggerPrefix`） |
| `GET ?action=jobs` | 最近任务记录（`?triggerKey=` 查单个） |
| `POST ?action=runnow` | 给 `sendBeacon` 用的简单请求，密钥放在请求体里 |
| `GET/POST ?action=outbox` | 拉取未读回传 / 确认已收 |
| `POST ?action=test` | 约 6 秒后发一条测试推送 |

### 可选变量

- `DAILY_CAP`：每天最多云端生成多少条，默认 300。

### 更新

一键部署会在你的 GitHub 里建一个仓库并自动部署。以后更新：把本目录的新代码同步到那个仓库，Cloudflare 会自动重新部署；或者重新点一次一键部署。中继里的数据（预约、订阅）不受影响。
