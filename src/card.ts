// Minecraft 服务器状态卡片（SVG）：把一次状态查询渲染成一张可分享的图。
// 纯字符串拼装，零第三方依赖；所有外部文本（MOTD、标题、地址）都做 XML 转义，
// 避免服务器 MOTD 里的 <script> 之类内容注入 SVG。
export interface StatusCardInput {
  edition: 'java' | 'bedrock'
  online: boolean
  host: string
  port: number
  version?: string
  motd?: string
  playersOnline?: number
  playersMax?: number
  latencyMs?: number
  error?: string
  title?: string
}

export function escapeXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

// 按显示宽度截断：CJK 等宽字符按 2 计，避免中文 MOTD 把卡片撑爆。
export function truncateByWidth(s: string, maxWidth: number): string {
  let width = 0
  let out = ''
  for (const ch of s.replace(/\s+/g, ' ').trim()) {
    const w = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/.test(ch) ? 2 : 1
    if (width + w > maxWidth) return out + '…'
    width += w
    out += ch
  }
  return out
}

export function renderStatusCard(input: StatusCardInput): string {
  const online = input.online
  const accent = online ? '#3fb950' : '#f85149'
  const title = escapeXml(truncateByWidth(input.title?.trim() || input.host, 42))
  const address = escapeXml(truncateByWidth(`${input.host}:${input.port}`, 48))
  const editionLabel = input.edition === 'bedrock' ? 'Bedrock' : 'Java'
  const statusLabel = online ? '在线' : '离线'
  const version = online && input.version ? escapeXml(truncateByWidth(input.version, 24)) : '—'
  const motdRaw = online ? (input.motd ?? '') : (input.error ?? '')
  const motd = escapeXml(truncateByWidth(motdRaw || (online ? '（无 MOTD）' : '服务器无响应'), 56))
  const playersOnline = Math.max(0, input.playersOnline ?? 0)
  const playersMax = Math.max(0, input.playersMax ?? 0)
  const ratio = online && playersMax > 0 ? Math.min(1, playersOnline / playersMax) : 0
  const barWidth = Math.round(560 * ratio)
  const latency = online && typeof input.latencyMs === 'number' ? `${Math.round(input.latencyMs)} ms` : '—'
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="180" viewBox="0 0 640 180" role="img" aria-label="${title} ${statusLabel}">`,
    `<rect width="640" height="180" rx="16" fill="#0d1117"/>`,
    `<rect width="640" height="180" rx="16" fill="none" stroke="#30363d"/>`,
    `<circle cx="40" cy="42" r="9" fill="${accent}"/>`,
    `<text x="60" y="50" font-family="system-ui,-apple-system,'Segoe UI',sans-serif" font-size="24" font-weight="600" fill="#e6edf3">${title}</text>`,
    `<text x="600" y="50" text-anchor="end" font-family="system-ui,-apple-system,'Segoe UI',sans-serif" font-size="16" fill="${accent}">${statusLabel}</text>`,
    `<text x="40" y="82" font-family="ui-monospace,SFMono-Regular,Menlo,monospace" font-size="15" fill="#8b949e">${address} · ${editionLabel} · ${version} · ${latency}</text>`,
    `<text x="40" y="112" font-family="system-ui,-apple-system,'Segoe UI',sans-serif" font-size="16" fill="#c9d1d9">${motd}</text>`,
    `<rect x="40" y="132" width="560" height="10" rx="5" fill="#21262d"/>`,
    `<rect x="40" y="132" width="${barWidth}" height="10" rx="5" fill="${accent}"/>`,
    `<text x="40" y="164" font-family="system-ui,-apple-system,'Segoe UI',sans-serif" font-size="15" fill="#8b949e">玩家 ${playersOnline} / ${playersMax}</text>`,
    `<text x="600" y="164" text-anchor="end" font-family="system-ui,-apple-system,'Segoe UI',sans-serif" font-size="13" fill="#6e7681">dsh-mc-status</text>`,
    `</svg>`,
  ].join('\n')
}

export function renderStatusMarkdown(input: StatusCardInput): string {
  const dot = input.online ? '🟢' : '🔴'
  const name = (input.title?.trim() || input.host).replace(/\|/g, '\\|')
  const lines = [
    `${dot} **${name}**（${input.host}:${input.port}，${input.edition === 'bedrock' ? 'Bedrock' : 'Java'}）`,
  ]
  if (input.online) {
    lines.push(`- 版本：${input.version || '—'}　玩家：${input.playersOnline ?? 0}/${input.playersMax ?? 0}　延迟：${typeof input.latencyMs === 'number' ? `${Math.round(input.latencyMs)} ms` : '—'}`)
    if (input.motd) lines.push(`- MOTD：${input.motd}`)
  } else {
    lines.push(`- 离线${input.error ? `（${input.error}）` : ''}`)
  }
  return lines.join('\n')
}
