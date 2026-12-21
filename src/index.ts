// dsh-mc-status — a `defineTool` tool plugin.
//
// 让 DSH 里的模型能回答「我的 Minecraft 服务器开着吗」「现在多少人在线」。
// 工具只做只读的 Server List Ping 查询：不登录、不改动服务器、不碰存档。
//
// ── Pitfalls this file already guards against ─────────────────────────────
// 1. `@deepseek-ai/dsh-tools` is pinned to the `next`-tag version in
//    package.json — npm's `latest` tag is a STALE 0.0.1-rc.1. Never run a bare
//    `npm i @deepseek-ai/dsh-tools` over it.
// 2. Registration is an EFFECT: `ctx.tools.register()` returns a disposer and
//    auto-attaches it to this plugin's fiber, so unloading unregisters the tool.
// 3. Load order = service dependencies (`inject`), never file order.
// 4. Pure ESM (`"type": "module"`); `@deepseek-ai/cordis` is types-only here
//    (`import type` is erased at compile — the host hands you `ctx` at runtime).
// 5. An object output schema MUST declare `additionalProperties` explicitly.
//    Marking each property `required: true` keeps `value` non-optional so
//    `render`/`presentationMeta` type-check cleanly. execute() therefore
//    always returns every field (see toToolResult() — offline fields fall back
//    to '', 0, [] or false instead of undefined).
//
import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { pingMinecraftServer, toToolResult } from './mcstatus.js'
import { pingBedrockServer, toBedrockToolResult } from './bedrock.js'
import { renderStatusCard, renderStatusMarkdown, type StatusCardInput } from './card.js'

// Plugin display name, shown in loader diagnostics.
export const name = 'wuyoukele-mc-status'

// Wait until the host's tool registry (`ctx.tools`) is ready before running.
export const inject = ['tools']

export function apply(ctx: Context) {
  ctx.tools.register(defineTool({
    // The name the model uses to call this tool.
    name: 'mc_server_status',
    // What the model sees — keep it task-relevant.
    description:
      '查询一个 Minecraft Java 版服务器的实时状态：是否在线、版本号、MOTD（服务器介绍）、在线玩家数/上限、在线玩家列表（sample）和延迟。用来回答“服务器开着吗”“现在多少人在线”这类问题。只做只读的状态查询，不登录、不改动服务器；支持 _minecraft._tcp SRV 解析。',

    // Parameter schema: the model's JSON arguments are validated against this
    // BEFORE execute() runs, and `args` is typed from it. A field with
    // `required: true` is mandatory; a bare field is optional.
    parameters: {
      host: {
        type: 'string',
        required: true,
        description: '服务器地址（域名或 IP，如 mc.example.com 或 1.2.3.4），不要带端口。',
      },
      port: {
        type: 'integer',
        description: '端口，默认 25565。',
      },
      timeoutMs: {
        type: 'integer',
        description: '超时毫秒数，默认 5000（1000–10000）。',
      },
    },

    output: {
      // Canonical JSON return value. Objects MUST set `additionalProperties`;
      // `required: true` marks every returned field (execute() always returns
      // them), which also makes `value` non-optional in render().
      schema: {
        type: 'object',
        properties: {
          online: { type: 'boolean', required: true, description: '服务器是否在线。' },
          host: { type: 'string', required: true, description: '查询的地址（原样返回）。' },
          port: { type: 'integer', required: true, description: '查询的端口。' },
          latencyMs: { type: 'integer', required: true, description: '建连到拿到状态响应的耗时（毫秒）。' },
          pingMs: { type: 'integer', required: true, description: 'ping/pong 往返耗时（毫秒）。' },
          version: { type: 'string', required: true, description: '服务器版本，如 1.20.1；离线时为空字符串。' },
          protocol: { type: 'integer', required: true, description: '服务器协议号；离线时为 0。' },
          playersOnline: { type: 'integer', required: true, description: '当前在线玩家数；离线时为 0。' },
          playersMax: { type: 'integer', required: true, description: '玩家上限；离线时为 0。' },
          playersSample: { type: 'array', items: { type: 'string' }, required: true, description: '在线玩家名列表（服务器只给一部分 sample）。' },
          motd: { type: 'string', required: true, description: '服务器 MOTD 纯文本（已去掉颜色码）；离线时为空字符串。' },
          hasFavicon: { type: 'boolean', required: true, description: '服务器是否提供了图标。' },
          error: { type: 'string', required: true, description: '失败原因；在线时为空字符串。' },
        },
        additionalProperties: false,
      },
      // render() projects the canonical value into model-facing content blocks.
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
    },

    // execute() returns ONLY the canonical value declared by output.schema.
    // args is typed from the parameter schema: { host: string, port?: number, timeoutMs?: number }.
    async execute(args) {
      const status = await pingMinecraftServer(
        args.host,
        args.port ?? 25565,
        args.timeoutMs ?? 5000,
      )
      return toToolResult(status)
    },
  }))

  ctx.tools.register(defineTool({
    name: 'mc_bedrock_status',
    description:
      '查询一个 Minecraft 基岩版（Bedrock，手机/主机/Win10 版）服务器的实时状态：是否在线、版本号、MOTD、在线玩家数/上限、世界名、游戏模式和延迟。走 RakNet Unconnected Ping（UDP，默认端口 19132），只做只读查询，不登录、不改动服务器。注意：新版 Bedrock 部分服务器只走 NetherNet，这类服务器查不到、会报 timeout。',

    parameters: {
      host: {
        type: 'string',
        required: true,
        description: '服务器地址（域名或 IP，如 play.example.com），不要带端口。',
      },
      port: {
        type: 'integer',
        description: 'UDP 端口，默认 19132。',
      },
      timeoutMs: {
        type: 'integer',
        description: '超时毫秒数，默认 5000（1000–10000）。',
      },
    },

    output: {
      schema: {
        type: 'object',
        properties: {
          online: { type: 'boolean', required: true, description: '服务器是否在线。' },
          host: { type: 'string', required: true, description: '查询的地址（原样返回）。' },
          port: { type: 'integer', required: true, description: '查询的端口。' },
          latencyMs: { type: 'integer', required: true, description: '发出 ping 到收到 pong 的耗时（毫秒）。' },
          motd: { type: 'string', required: true, description: '服务器 MOTD 纯文本（已去掉颜色码）；离线时为空字符串。' },
          protocol: { type: 'integer', required: true, description: '服务器协议号；离线时为 0。' },
          version: { type: 'string', required: true, description: '服务器版本，如 1.21.44；离线时为空字符串。' },
          playersOnline: { type: 'integer', required: true, description: '当前在线玩家数；离线时为 0。' },
          playersMax: { type: 'integer', required: true, description: '玩家上限；离线时为 0。' },
          levelName: { type: 'string', required: true, description: '世界名；离线时为空字符串。' },
          gamemode: { type: 'string', required: true, description: '游戏模式，如 Survival；离线时为空字符串。' },
          error: { type: 'string', required: true, description: '失败原因；在线时为空字符串。' },
        },
        additionalProperties: false,
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
    },

    async execute(args) {
      const status = await pingBedrockServer(
        args.host,
        args.port ?? 19132,
        args.timeoutMs ?? 5000,
      )
      return toBedrockToolResult(status)
    },
  }))

  ctx.tools.register(defineTool({
    name: 'mc_status_card',
    description:
      '查询一个 Minecraft 服务器（Java 或基岩版 Bedrock）并生成一张可分享的状态卡片：返回 SVG 图片源码和 Markdown 摘要（在线状态、版本、MOTD、玩家数、延迟）。适合把服务器状态发到群里、论坛或 README。只做只读查询，不登录、不改动服务器。',

    parameters: {
      host: {
        type: 'string',
        required: true,
        description: '服务器地址（域名或 IP），不要带端口。',
      },
      edition: {
        type: 'string',
        description: '版本：java（默认）或 bedrock。',
      },
      port: {
        type: 'integer',
        description: '端口，Java 默认 25565，Bedrock 默认 19132。',
      },
      timeoutMs: {
        type: 'integer',
        description: '超时毫秒数，默认 5000（1000–10000）。',
      },
      title: {
        type: 'string',
        description: '卡片标题，默认用服务器地址。',
      },
    },

    output: {
      schema: {
        type: 'object',
        properties: {
          online: { type: 'boolean', required: true, description: '服务器是否在线。' },
          edition: { type: 'string', required: true, description: 'java 或 bedrock。' },
          host: { type: 'string', required: true, description: '查询的地址（原样返回）。' },
          port: { type: 'integer', required: true, description: '查询的端口。' },
          version: { type: 'string', required: true, description: '服务器版本；离线时为空字符串。' },
          motd: { type: 'string', required: true, description: '服务器 MOTD 纯文本；离线时为空字符串。' },
          playersOnline: { type: 'integer', required: true, description: '当前在线玩家数；离线时为 0。' },
          playersMax: { type: 'integer', required: true, description: '玩家上限；离线时为 0。' },
          latencyMs: { type: 'integer', required: true, description: '查询耗时（毫秒）；离线时为 0。' },
          svg: { type: 'string', required: true, description: '640×180 状态卡片的 SVG 源码，可直接存为 .svg 文件分享。' },
          markdown: { type: 'string', required: true, description: '可直接粘贴到群聊/论坛的 Markdown 状态摘要。' },
          error: { type: 'string', required: true, description: '失败原因；在线时为空字符串。' },
        },
        additionalProperties: false,
      },
      render: (_args, value) => [{ type: 'text', text: `${value.markdown}\n\n\`\`\`svg\n${value.svg}\n\`\`\`` }],
    },

    async execute(args) {
      const edition = args.edition === 'bedrock' ? 'bedrock' : 'java'
      const port = args.port ?? (edition === 'bedrock' ? 19132 : 25565)
      const timeoutMs = args.timeoutMs ?? 5000
      const status = edition === 'bedrock'
        ? await pingBedrockServer(args.host, port, timeoutMs)
        : await pingMinecraftServer(args.host, port, timeoutMs)
      const cardInput: StatusCardInput = {
        edition,
        online: status.online,
        host: status.host,
        port: status.port,
        version: status.version,
        motd: status.motd,
        playersOnline: status.playersOnline,
        playersMax: status.playersMax,
        latencyMs: status.latencyMs,
        error: status.error,
        title: args.title,
      }
      return {
        online: status.online,
        edition,
        host: status.host,
        port: status.port,
        version: status.version ?? '',
        motd: status.motd ?? '',
        playersOnline: status.playersOnline ?? 0,
        playersMax: status.playersMax ?? 0,
        latencyMs: Math.round(status.latencyMs ?? 0),
        svg: renderStatusCard(cardInput),
        markdown: renderStatusMarkdown(cardInput),
        error: status.error ?? '',
      }
    },
  }))

  // Self-check (spike-proven): confirm the tools actually landed in the registry.
  console.log(
    `[wuyoukele-mc-status] registered "mc_server_status" — listed=${ctx.tools.get('mc_server_status') !== undefined}; ` +
    `registered "mc_bedrock_status" — listed=${ctx.tools.get('mc_bedrock_status') !== undefined}; ` +
    `registered "mc_status_card" — listed=${ctx.tools.get('mc_status_card') !== undefined}`,
  )
}
