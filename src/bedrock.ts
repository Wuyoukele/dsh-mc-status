// Minecraft Bedrock 版服务器状态查询（RakNet Unconnected Ping 协议）
// 纯 Node.js 实现，零第三方依赖；不登录、不改服务器，只做只读的状态查询。
// 协议参考 wiki.vg/Raknet_Protocol（公开规范）：
//   请求 0x01 + int64 时间戳 + 16 字节 magic + int64 客户端 GUID
//   响应 0x1c + int64 时间戳 + int64 服务器 GUID + 16 字节 magic
//        + uint16BE 字符串长度 + "MCPE;MOTD;协议号;版本;在线;上限;服务器ID;世界名;游戏模式;模式编号;IPv4端口;IPv6端口"
// 注意：新版 Bedrock（26.50+）部分服务器默认走 NetherNet（WebRTC 信令），
// 这类服务器不回 RakNet ping，会报 timeout——这是协议边界，不是查询出错。
import dgram from 'node:dgram';
import { stripColorCodes, validateInput } from './mcstatus.js';

export const RAKNET_MAGIC = Buffer.from([
  0x00, 0xff, 0xff, 0x00, 0xfe, 0xfe, 0xfe, 0xfe, 0xfd, 0xfd, 0xfd, 0xfd, 0x12, 0x34, 0x56, 0x78,
]);

export interface BedrockServerStatus {
  online: boolean;
  host: string;
  port: number;
  latencyMs?: number; // 发出 ping 到收到 pong 的耗时
  motd?: string; // 已去掉颜色码的纯文本
  protocol?: number;
  version?: string; // 如 "1.21.44"
  playersOnline?: number;
  playersMax?: number;
  levelName?: string; // 世界名
  gamemode?: string; // 如 "Survival"
  error?: string; // online=false 时的失败原因
}

export function buildUnconnectedPing(timestampMs: number, clientGuid: bigint): Buffer {
  const buf = Buffer.alloc(1 + 8 + 16 + 8);
  buf[0] = 0x01;
  buf.writeBigInt64BE(BigInt(timestampMs), 1);
  RAKNET_MAGIC.copy(buf, 9);
  buf.writeBigInt64BE(clientGuid, 25);
  return buf;
}

/** 解析 Unconnected Pong；格式不对时抛错，调用方转成 error 字段。 */
export function parseUnconnectedPong(buf: Buffer): Omit<BedrockServerStatus, 'online' | 'host' | 'port' | 'latencyMs' | 'error'> {
  if (buf.length < 1 + 8 + 8 + 16 + 2) throw new Error('invalid_response: pong too short');
  if (buf[0] !== 0x1c) throw new Error(`invalid_response: unexpected pong id 0x${buf[0].toString(16)}`);
  const magic = buf.subarray(17, 33);
  if (!magic.equals(RAKNET_MAGIC)) throw new Error('invalid_response: pong magic mismatch');
  const strLen = buf.readUInt16BE(33);
  const text = buf.subarray(35, 35 + strLen).toString('utf8');
  const parts = text.split(';');
  if (parts[0] !== 'MCPE' && parts[0] !== 'MCEE') {
    throw new Error('invalid_response: pong string is not a Bedrock server id');
  }
  const toInt = (s: string | undefined): number | undefined => {
    const n = Number.parseInt(s ?? '', 10);
    return Number.isFinite(n) ? n : undefined;
  };
  return {
    motd: parts[1] !== undefined ? stripColorCodes(parts[1]) : undefined,
    protocol: toInt(parts[2]),
    version: parts[3] || undefined,
    playersOnline: toInt(parts[4]),
    playersMax: toInt(parts[5]),
    levelName: parts[7] ? stripColorCodes(parts[7]) : undefined,
    gamemode: parts[8] || undefined,
  };
}

export async function pingBedrockServer(
  host: string,
  port = 19132,
  timeoutMs = 5000,
): Promise<BedrockServerStatus> {
  validateInput(host, port, timeoutMs);
  const base: BedrockServerStatus = { online: false, host, port };
  const startedAt = Date.now();

  return new Promise<BedrockServerStatus>((resolve) => {
    const socket = dgram.createSocket('udp4');
    let settled = false;
    const finish = (result: BedrockServerStatus): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        socket.close();
      } catch {
        // ignore
      }
      resolve(result);
    };

    const timer = setTimeout(() => {
      finish({
        ...base,
        error:
          'timeout: no RakNet pong within ' + timeoutMs +
          'ms (server offline, UDP port closed, or a NetherNet-only Bedrock server)',
      });
    }, timeoutMs);

    socket.on('error', (err: NodeJS.ErrnoException) => {
      const code = err.code ?? 'unknown';
      const reason =
        code === 'ENOTFOUND' || code === 'EAI_AGAIN'
          ? 'dns_error: hostname could not be resolved'
          : code === 'ECONNREFUSED'
            ? 'connection_refused: server is offline or UDP port is closed'
            : `network_error: ${code}`;
      finish({ ...base, error: reason });
    });

    socket.on('message', (msg: Buffer) => {
      try {
        const parsed = parseUnconnectedPong(msg);
        finish({ ...base, online: true, latencyMs: Date.now() - startedAt, ...parsed });
      } catch (err) {
        finish({ ...base, error: err instanceof Error ? err.message : String(err) });
      }
    });

    const ping = buildUnconnectedPing(startedAt, BigInt(startedAt) ^ 0x5a5a5a5an);
    socket.send(ping, port, host, (err) => {
      if (err) {
        const code = (err as NodeJS.ErrnoException).code ?? 'unknown';
        finish({
          ...base,
          error:
            code === 'ENOTFOUND' || code === 'EAI_AGAIN'
              ? 'dns_error: hostname could not be resolved'
              : `network_error: ${code}`,
        });
      }
    });
  });
}

/** 工具返回的严格形态：所有字段永远存在、永远是声明的类型（离线时用默认值兜底）。 */
export interface BedrockStatusToolResult {
  online: boolean;
  host: string;
  port: number;
  latencyMs: number;
  motd: string;
  protocol: number;
  version: string;
  playersOnline: number;
  playersMax: number;
  levelName: string;
  gamemode: string;
  error: string;
}

export function toBedrockToolResult(s: BedrockServerStatus): BedrockStatusToolResult {
  return {
    online: s.online,
    host: s.host,
    port: s.port,
    latencyMs: s.latencyMs ?? 0,
    motd: s.motd ?? '',
    protocol: s.protocol ?? 0,
    version: s.version ?? '',
    playersOnline: s.playersOnline ?? 0,
    playersMax: s.playersMax ?? 0,
    levelName: s.levelName ?? '',
    gamemode: s.gamemode ?? '',
    error: s.error ?? '',
  };
}
