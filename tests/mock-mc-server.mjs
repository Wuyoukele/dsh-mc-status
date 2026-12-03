// Mock Minecraft 服务器（讲 Server List Ping 协议），供测试使用。
// 不依赖真实服务器；返回的 JSON 与真实服务器的 status 响应格式一致。
import net from 'node:net';
import { encodeVarInt, decodeVarInt } from '../src/mcstatus.ts';

export const CANNED = {
  version: { name: '1.20.1', protocol: 763 },
  players: {
    max: 20,
    online: 2,
    sample: [
      { name: 'Steve', id: '00000000-0000-0000-0000-000000000001' },
      { name: 'Alex', id: '00000000-0000-0000-0000-000000000002' },
    ],
  },
  description: { text: '', extra: [{ text: '§a欢迎来到' }, { text: ' §b测试服务器' }] },
  favicon: 'data:image/png;base64,iVBORw0KGgo=',
};

export function buildPacket(id, payload) {
  const body = Buffer.concat([encodeVarInt(id), payload]);
  return Buffer.concat([encodeVarInt(body.length), body]);
}

/** 正常 mock：握手后回 canned 状态，ping 包原样 echo。 */
export function startMockServer() {
  return new Promise((resolveListen) => {
    const server = net.createServer((socket) => {
      let buf = Buffer.alloc(0);
      socket.on('data', (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        const packets = [];
        let off = 0;
        while (off < buf.length) {
          try {
            const { value: len, bytes: lb } = decodeVarInt(buf, off);
            if (buf.length < off + lb + len) break;
            packets.push(buf.subarray(off + lb, off + lb + len));
            off += lb + len;
          } catch {
            break;
          }
        }
        buf = buf.subarray(off);
        for (const p of packets) {
          const { value: id, bytes: idb } = decodeVarInt(p, 0);
          if (id === 0x00) {
            if (p.length > idb) {
              // 握手包：忽略
            } else {
              // 状态请求包：回答
              const json = Buffer.from(JSON.stringify(CANNED), 'utf8');
              const payload = Buffer.concat([encodeVarInt(json.length), json]);
              socket.write(buildPacket(0x00, payload));
            }
          } else if (id === 0x01) {
            socket.write(buildPacket(0x01, p.subarray(idb))); // echo ping payload
          }
        }
      });
    });
    server.listen(0, '127.0.0.1', () => resolveListen(server));
  });
}

/** 只接受连接、永远不回复（超时测试）。 */
export function startSilentServer() {
  return new Promise((resolveListen) => {
    const server = net.createServer(() => {});
    server.listen(0, '127.0.0.1', () => resolveListen(server));
  });
}

/** 状态请求回无效 JSON（坏响应测试）。 */
export function startGarbageServer() {
  return new Promise((resolveListen) => {
    const server = net.createServer((socket) => {
      socket.on('data', () => {
        const bad = Buffer.from('this is not json{', 'utf8');
        const payload = Buffer.concat([encodeVarInt(bad.length), bad]);
        socket.write(buildPacket(0x00, payload));
      });
    });
    server.listen(0, '127.0.0.1', () => resolveListen(server));
  });
}
