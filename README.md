# dsh-mc-status

> DeepSeek Harness 工具插件：让 DSH 里的模型能回答「我的 Minecraft 服务器开着吗」「现在多少人在线」。
>
> 查的是 **Minecraft Java 版和基岩版（Bedrock）**服务器的实时状态：是否在线、版本号、MOTD、在线玩家数/上限、延迟（Java 版另有在线玩家列表）。
> 只做只读的状态查询，不登录、不改动服务器、不碰存档。

![演示：问一句，工具返回实时状态；13/13 测试通过；装进真实 DSH 验证](docs/demo.png)

## 安装

```sh
dsh plugin --profile web add github:Wuyoukele/dsh-mc-status
```

## 用法

装好后直接在 DSH 里问模型，比如：

- 「我的 MC 服务器现在多少人在线？」
- 「mc.example.com 开着吗？是什么版本？」

模型会调用 `mc_server_status` 工具，返回类似这样的结果：

```json
{
  "online": true,
  "host": "mc.example.com",
  "port": 25565,
  "latencyMs": 42,
  "pingMs": 38,
  "version": "1.20.1",
  "protocol": 763,
  "playersOnline": 2,
  "playersMax": 20,
  "playersSample": ["Steve", "Alex"],
  "motd": "欢迎来到测试服务器",
  "hasFavicon": true,
  "error": ""
}
```

服务器离线时返回 `online: false`，并在 `error` 里说明原因（`connection_refused` / `timeout` / `dns_error` / `invalid_response`），其余字段用默认值兜底（空字符串、0、空列表）。

| 参数 | 必填 | 说明 |
| --- | --- | --- |
| `host` | 是 | 服务器地址（域名或 IP，不要带端口） |
| `port` | 否 | 端口，默认 25565 |
| `timeoutMs` | 否 | 超时毫秒数，默认 5000（1000–10000） |

### 基岩版（Bedrock）

问基岩版服务器时模型会调用 `mc_bedrock_status` 工具（UDP，默认端口 19132），返回在线状态、版本、MOTD、在线玩家数/上限、世界名、游戏模式和延迟。参数同上（`port` 默认 19132）。

注意：新版 Bedrock（26.50+）部分服务器只走 NetherNet（WebRTC 信令），这类服务器不回 RakNet ping，会报 `timeout`——这是协议边界，不是插件出错。

### 状态卡片（v0.3.0）

想把服务器状态发到群里或论坛时，让模型调用 `mc_status_card` 工具：查一次状态，返回一张 640×180 的 SVG 状态卡片源码（可存为 `.svg` 文件分享）和一份可直接粘贴的 Markdown 摘要。参数：`host`（必填）、`edition`（`java` 默认 / `bedrock`）、`port`、`timeoutMs`、`title`（卡片标题，默认用服务器地址）。卡片里所有外部文本（MOTD、标题）都做了 XML 转义，恶意 MOTD 注入不了标记。

## 它是怎么工作的

- 走 Minecraft 的 **Server List Ping** 协议（公开规范）：握手 → 状态请求 → ping/pong，全程纯 TCP，不需要任何账号或密钥。
- 基岩版走 **RakNet Unconnected Ping**（公开规范）：一个 UDP 包问、一个 UDP 包答，解析 `MCPE;MOTD;协议号;版本;在线;上限;…` 字符串。
- 默认端口时会先查 `_minecraft._tcp.<host>` 的 SRV 记录（很多服务器用 SRV 指到真实地址），查不到就直连。
- MOTD 可能是字符串或聊天组件对象，插件会展平成纯文本并去掉 `§` 颜色码；服务器图标（favicon）只返回「有没有」，不回传图片数据。

## 声明

- 本插件为原创作品，与 Mojang、Microsoft、DeepSeek 均无隶属关系。Minecraft 是 Mojang Synergies AB 的商标。
- 仅供个人学习使用；请勿用它频繁查询或骚扰他人的服务器。
- 如权利人认为本插件有侵权内容，可提 Issue 要求删除。

## 开发与测试

```sh
pnpm install
pnpm run build        # tsc → dist/index.js（纯 ESM）
pnpm test             # 29 个测试：Java 协议、Bedrock RakNet、状态卡片、mock 服务器、插件接线
```

测试不依赖真实服务器和任何 API key：用讲 SLP 协议的 mock 服务器做端到端验证（在线/离线/超时/坏响应/输入校验全覆盖），再用桩 ctx 验证插件加载与工具注册。

无 key 验证（装进真实 DSH 里）：

```sh
dsh plugin --profile my-profile add ./dsh-mc-status
dsh --profile my-profile --dump-config | grep wuyoukele-mc-status   # 配置树里有本插件
dsh --profile my-profile web                                          # 启动日志里有 [wuyoukele-mc-status] registered "mc_server_status" — listed=true
```

模型真正调用工具的端到端需要 `DEEPSEEK_API_KEY`，无 key 时只能验证到加载/注册这一步。

## 兼容性

- DSH `0.2.2-rc.5`（`@deepseek-ai/dsh-tools` 已锁定该版本——npm `latest` 是过期的 0.0.1-rc.1，别手动覆盖）。
- Node `^22.19.0 || >=24.0.0`。
- `dsh plugin add` 需要 pnpm 在 PATH 上。

## License

MIT
