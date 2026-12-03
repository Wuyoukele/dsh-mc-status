// Minecraft Java 版服务器状态查询（Server List Ping 协议）
// 纯 Node.js 实现，零第三方依赖；不登录、不改服务器，只做只读的状态查询。
// 协议参考 wiki.vg/Server_List_Ping（公开规范）。
import net from 'node:net';
import dns from 'node:dns';

export interface McServerStatus {
  online: boolean;
  host: string;
  port: number;
  latencyMs?: number; // 建连到拿到状态响应的耗时
  pingMs?: number; // ping/pong 往返耗时
  version?: string; // 如 "1.20.1"
  protocol?: number;
  playersOnline?: number;
  playersMax?: number;
  playersSample?: string[]; // 在线玩家名（服务器只给一部分 sample）
  motd?: string; // 已去掉颜色码的纯文本
  hasFavicon?: boolean;
  error?: string; // online=false 时的失败原因
}

export function validateInput(host: string, port: number, timeoutMs: number): void {
  if (typeof host !== 'string' || host.trim().length === 0 || host.length > 253) {
    throw new Error('invalid host: must be a non-empty hostname (max 253 chars)');
  }
  if (/[\s\x00-\x1f\x7f]/.test(host)) {
    throw new Error('invalid host: must not contain whitespace or control characters');
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('invalid port: must be an integer between 1 and 65535');
  }
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 10000) {
    throw new Error('invalid timeout: must be an integer between 1000 and 10000 ms');
  }
}

export function encodeVarInt(value: number): Buffer {
  const bytes: number[] = [];
  let v = value >>> 0;
  do {
    let byte = v & 0x7f;
    v >>>= 7;
    if (v !== 0) byte |= 0x80;
    bytes.push(byte);
  } while (v !== 0);
  return Buffer.from(bytes);
}

export function decodeVarInt(buf: Buffer, offset = 0): { value: number; bytes: number } {
  let value = 0;
  let shift = 0;
  let bytes = 0;
  for (;;) {
    if (offset + bytes >= buf.length) throw new Error('truncated varint');
    const byte = buf[offset + bytes];
    bytes += 1;
    value |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) break;
    shift += 7;
    if (shift >= 35) throw new Error('varint too long');
  }
  return { value, bytes };
}

export function encodeString(s: string): Buffer {
  const body = Buffer.from(s, 'utf8');
  return Buffer.concat([encodeVarInt(body.length), body]);
}

function buildPacket(id: number, payload: Buffer): Buffer {
  const body = Buffer.concat([encodeVarInt(id), payload]);
  return Buffer.concat([encodeVarInt(body.length), body]);
}

/** 把 MOTD（字符串或聊天组件对象）展平成纯文本，并去掉 § 颜色码。 */
export function flattenMotd(desc: unknown): string {
  if (typeof desc === 'string') return stripColorCodes(desc);
  if (desc && typeof desc === 'object') {
    const obj = desc as { text?: unknown; extra?: unknown };
    let out = '';
    if (typeof obj.text === 'string') out += obj.text;
    if (Array.isArray(obj.extra)) {
      for (const part of obj.extra) out += flattenMotd(part);
    }
    return stripColorCodes(out);
  }
  return '';
}

export function stripColorCodes(s: string): string {
  return s.replace(/§[0-9a-fk-or]/gi, '');
}

function isIpLiteral(host: string): boolean {
  return net.isIP(host) !== 0;
}

/** 仅在默认端口时尝试 SRV（_minecraft._tcp.<host>）；失败则静默回落到直连。 */
async function resolveSrv(host: string, port: number): Promise<{ host: string; port: number }> {
  if (port !== 25565 || isIpLiteral(host)) return { host, port };
  try {
    const records = await dns.promises.resolveSrv(`_minecraft._tcp.${host}`);
    if (records.length > 0) {
      const first = records[0];
      if (first.name && first.port) return { host: first.name, port: first.port };
    }
  } catch {
    // 无 SRV 记录或 DNS 失败：回落直连
  }
  return { host, port };
}

/** 从 socket 上读一个完整数据包（VarInt 长度前缀 + 内容）。 */
class PacketReader {
  private buffer = Buffer.alloc(0);
  private waiters: Array<(packet: Buffer) => void> = [];

  push(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    this.drain();
  }

  private drain(): void {
    for (;;) {
      if (this.buffer.length === 0) return;
      let length: number;
      let lengthBytes: number;
      try {
        ({ value: length, bytes: lengthBytes } = decodeVarInt(this.buffer, 0));
      } catch {
        return; // 长度字段还没收全，等更多数据
      }
      if (this.buffer.length < lengthBytes + length) return; // 包体还没收全
      const packet = this.buffer.subarray(lengthBytes, lengthBytes + length);
      this.buffer = this.buffer.subarray(lengthBytes + length);
      const waiter = this.waiters.shift();
      if (waiter) waiter(packet);
      // 没有等待者时丢弃该包（本工具一次只等一个包，不会发生）
    }
  }

  readPacket(): Promise<Buffer> {
    return new Promise((resolve) => {
      this.waiters.push(resolve);
      this.drain();
    });
  }
}

function parseStatusPacket(packet: Buffer): { json: Record<string, any> } {
  const { value: packetId, bytes: idBytes } = decodeVarInt(packet, 0);
  if (packetId !== 0x00) throw new Error(`unexpected status packet id: ${packetId}`);
  const { value: jsonLength, bytes: jsonLengthBytes } = decodeVarInt(packet, idBytes);
  const jsonStart = idBytes + jsonLengthBytes;
  const jsonText = packet.subarray(jsonStart, jsonStart + jsonLength).toString('utf8');
  let json: unknown;
  try {
    json = JSON.parse(jsonText);
  } catch {
    throw new Error('invalid_response: status JSON is not valid JSON');
  }
  if (!json || typeof json !== 'object') throw new Error('invalid_response: status JSON is not an object');
  return { json: json as Record<string, any> };
}

export async function pingMinecraftServer(
  host: string,
  port = 25565,
  timeoutMs = 5000,
): Promise<McServerStatus> {
  validateInput(host, port, timeoutMs);
  const base: McServerStatus = { online: false, host, port };
  const target = await resolveSrv(host, port);

  const startedAt = Date.now();
  return new Promise<McServerStatus>((resolve) => {
    let settled = false;
    const finish = (result: McServerStatus): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        socket.destroy();
      } catch {
        // ignore
      }
      resolve(result);
    };

    const timer = setTimeout(() => {
      finish({ ...base, error: 'timeout: server did not respond within ' + timeoutMs + 'ms' });
    }, timeoutMs);

    const socket = net.createConnection({ host: target.host, port: target.port });
    const reader = new PacketReader();
    socket.on('data', (chunk: Buffer) => reader.push(chunk));
    socket.on('error', (err: NodeJS.ErrnoException) => {
      const code = err.code ?? 'unknown';
      const reason =
        code === 'ECONNREFUSED'
          ? 'connection_refused: server is offline or port is closed'
          : code === 'ENOTFOUND'
            ? 'dns_error: hostname could not be resolved'
            : code === 'ETIMEDOUT'
              ? 'timeout: connection timed out'
              : `network_error: ${code}`;
      finish({ ...base, error: reason });
    });

    socket.on('connect', () => {
      (async () => {
        try {
          // 握手包：协议版本 47，下一状态 1（status）
          const handshakePayload = Buffer.concat([
            encodeVarInt(47),
            encodeString(host),
            (() => {
              const b = Buffer.alloc(2);
              b.writeUInt16BE(target.port, 0);
              return b;
            })(),
            encodeVarInt(1),
          ]);
          socket.write(buildPacket(0x00, handshakePayload));
          socket.write(buildPacket(0x00, Buffer.alloc(0))); // 状态请求包
          const statusPacket = await reader.readPacket();
          const latencyMs = Date.now() - startedAt;
          const { json } = parseStatusPacket(statusPacket);

          const result: McServerStatus = {
            ...base,
            online: true,
            latencyMs,
            version: typeof json.version?.name === 'string' ? json.version.name : undefined,
            protocol:
              typeof json.version?.protocol === 'number' ? json.version.protocol : undefined,
            playersOnline:
              typeof json.players?.online === 'number' ? json.players.online : undefined,
            playersMax: typeof json.players?.max === 'number' ? json.players.max : undefined,
            playersSample: Array.isArray(json.players?.sample)
              ? json.players.sample
                  .filter((p: unknown) => p && typeof (p as { name?: unknown }).name === 'string')
                  .map((p: { name: string }) => p.name)
              : [],
            motd: json.description !== undefined ? flattenMotd(json.description) : undefined,
            hasFavicon: typeof json.favicon === 'string',
          };

          // ping/pong 测延迟
          try {
            const payload = Buffer.alloc(8);
            payload.writeBigInt64BE(BigInt(Date.now()), 0);
            const pingStarted = Date.now();
            socket.write(buildPacket(0x01, payload));
            const pong = await reader.readPacket();
            const { value: pongId } = decodeVarInt(pong, 0);
            if (pongId === 0x01) result.pingMs = Date.now() - pingStarted;
          } catch {
            // ping 失败不影响状态结果
          }
          finish(result);
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          finish({ ...base, error: message });
        }
      })();
    });
  });
}

/** 工具返回的严格形态：所有字段永远存在、永远是声明的类型（离线时用默认值兜底）。 */
export interface McStatusToolResult {
  online: boolean;
  host: string;
  port: number;
  latencyMs: number;
  pingMs: number;
  version: string;
  protocol: number;
  playersOnline: number;
  playersMax: number;
  playersSample: string[];
  motd: string;
  hasFavicon: boolean;
  error: string;
}

export function toToolResult(s: McServerStatus): McStatusToolResult {
  return {
    online: s.online,
    host: s.host,
    port: s.port,
    latencyMs: s.latencyMs ?? 0,
    pingMs: s.pingMs ?? 0,
    version: s.version ?? '',
    protocol: s.protocol ?? 0,
    playersOnline: s.playersOnline ?? 0,
    playersMax: s.playersMax ?? 0,
    playersSample: s.playersSample ?? [],
    motd: s.motd ?? '',
    hasFavicon: s.hasFavicon ?? false,
    error: s.error ?? '',
  };
}
