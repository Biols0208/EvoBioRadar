// Pure, zero-DB, zero-network WeChat daily digest formatting and channel builders.
// Supports WeCom group robot webhook, ServerChan (SCT / sc3 sctp), and PushPlus.

export type WechatChannel = "wecom_webhook" | "serverchan" | "pushplus";

export interface WechatDigestInput {
  date: string;
  siteUrl: string;
  channel?: WechatChannel | null;
  mustRead: Array<{
    id: string;
    title: string;
    titleZh?: string | null;
    sourceName: string;
    journal?: string | null;
    score: number | null;
    relevanceScore?: number | null;
    reason?: string | null;
  }>;
  myResearch: Array<{
    id: string;
    title: string;
    relevanceScore: number;
    strategy: string;
  }>;
  updates: Array<{
    kind: "software" | "dataset";
    title: string;
    detail: string;
    url?: string | null;
  }>;
  risingTrends: Array<{
    name: string;
    count30d: number;
    growthRate: number;
    status: string;
  }>;
  deadlines?: Array<{
    title: string;
    dueDate: string;
    daysLeft: number;
    kindLabel: string;
    subtitle?: string | null;
    url?: string | null;
  }>;
  piAndUpgrades?: Array<{
    kind: "pi_work" | "version_upgrade";
    title: string;
    titleZh?: string | null;
    detail: string;
    url: string;
  }>;
  hotAlerts?: Array<{
    id: string;
    title: string;
    titleZh?: string | null;
    feedName: string;
    url: string;
  }>;
  weeklySummary?: {
    calls7d: number;
    tokens7d: number;
    estimatedRmb7d?: number;
  } | null;
}

const WECOM_MAX_MARKDOWN_BYTES = 3850;
const LONG_CHANNEL_MAX_BYTES = 12000;

function trimBodyKeepingFooter(body: string, footer: string, maxBytes: number): string {
  const full = `${body}\n\n${footer}`;
  if (Buffer.byteLength(full, "utf8") <= maxBytes) return full;
  const notice = "\n\n...(内容较长已按优先级精简，点击下方入口查看完整内容)";
  const footerBlock = `${notice}\n\n${footer}`;
  const budget = Math.max(240, maxBytes - Buffer.byteLength(footerBlock, "utf8"));
  let out = "";
  let used = 0;
  for (const ch of body) {
    const chBytes = Buffer.byteLength(ch, "utf8");
    if (used + chBytes > budget) break;
    out += ch;
    used += chBytes;
  }
  return `${out.trimEnd()}${footerBlock}`;
}

export function detectWechatChannel(env: Record<string, string | undefined>): WechatChannel | null {
  const wecom = env.WECHAT_WEBHOOK_URL?.trim() ?? "";
  if (wecom.startsWith("https://qyapi.weixin.qq.com/")) return "wecom_webhook";
  if ((env.WECHAT_SERVERCHAN_SENDKEY?.trim() ?? "") !== "") return "serverchan";
  if ((env.WECHAT_PUSHPLUS_TOKEN?.trim() ?? "") !== "") return "pushplus";
  return null;
}

const STRATEGY_ZH: Record<string, string> = {
  focus: "重点推荐",
  method: "方法必读",
  cross_disciplinary: "跨界启发",
  frontier: "前沿必读",
  data_resource: "数据资源",
};

function formatCountdownTag(daysLeft: number): string {
  if (daysLeft < 0) return `已逾期 ${Math.abs(daysLeft)} 天`;
  if (daysLeft === 0) return "今天截止";
  return `剩 ${daysLeft} 天`;
}

function capTitle(raw: string, maxChars = 110): string {
  const clean = raw.replace(/[\r\n]+/g, " ").replace(/\s+/g, " ").trim();
  return clean.length <= maxChars ? clean : `${clean.slice(0, maxChars - 1).trimEnd()}…`;
}

export function buildWechatDigestMarkdown(input: WechatDigestInput): string {
  const base = input.siteUrl.replace(/\/+$/, "");
  const lines: string[] = [`# EvoBioRadar 科研早报 · ${input.date}`];

  if (input.deadlines && input.deadlines.length > 0) {
    lines.push("", "## ⏰ 近期节点与提醒");
    for (const dl of input.deadlines.slice(0, 4)) {
      const countdown = formatCountdownTag(dl.daysLeft);
      const t = capTitle(dl.title, 70);
      const linkTitle = dl.url ? `[${t}](${dl.url})` : t;
      const sub = dl.subtitle ? `（${dl.subtitle}）` : "";
      lines.push(`- **${countdown}** · [${dl.kindLabel}] ${linkTitle} · ${dl.dueDate}${sub}`);
    }
  }

  if (input.piAndUpgrades && input.piAndUpgrades.length > 0) {
    lines.push("", "## 🎯 大佬 PI 新作与预印本转正");
    for (const p of input.piAndUpgrades.slice(0, 4)) {
      const tag = p.kind === "pi_work" ? "PI新作" : "已转正";
      const mainTitle = p.titleZh && p.titleZh.trim() && p.titleZh.trim() !== p.title.trim()
        ? p.titleZh.trim()
        : p.title.trim();
      lines.push(`- [${tag}] [${capTitle(mainTitle, 96)}](${p.url})（${p.detail}）`);
    }
  }

  const isLongChannel = input.channel === "serverchan" || input.channel === "pushplus";
  const titleCap = isLongChannel ? 120 : 64;
  const reasonCap = isLongChannel ? 100 : 56;

  lines.push("", "## 🔥 今日必读");
  if (input.mustRead.length === 0) {
    lines.push("- 近 36 小时暂无新增高分论文");
  } else {
    for (const [idx, item] of input.mustRead.slice(0, 5).entries()) {
      const venue = item.journal || item.sourceName;
      const numericScore = item.score !== null && item.score !== undefined ? Number(item.score) : NaN;
      const score = Number.isFinite(numericScore) ? ` · ${Math.round(numericScore)}分` : "";
      const relNum = item.relevanceScore !== null && item.relevanceScore !== undefined ? Number(item.relevanceScore) : NaN;
      const rel = Number.isFinite(relNum) && relNum >= 60 ? ` · 相关${Math.round(relNum)}` : "";
      const zh = item.titleZh?.trim();
      const raw = item.title.trim();
      const primary = capTitle(zh || raw, titleCap);
      lines.push(`${idx + 1}. [${primary}](${base}/items/${encodeURIComponent(item.id)})（${venue}${score}${rel}）`);
      if (zh && raw && zh !== raw && isLongChannel) {
        lines.push(`   *${capTitle(raw, 130)}*`);
      }
      if (item.reason?.trim()) {
        lines.push(`   > ${capTitle(item.reason, reasonCap)}`);
      }
    }
  }

  if (input.myResearch.length > 0) {
    lines.push("", "## 我的研究高相关");
    for (const item of input.myResearch.slice(0, 4)) {
      const label = STRATEGY_ZH[item.strategy] ?? item.strategy;
      lines.push(`- [${label}] [${capTitle(item.title, 100)}](${base}/items/${encodeURIComponent(item.id)})（相关 ${item.relevanceScore}）`);
    }
  }

  if (input.hotAlerts && input.hotAlerts.length > 0) {
    lines.push("", "## 📡 科研热点与快讯");
    for (const h of input.hotAlerts.slice(0, 3)) {
      const display = h.titleZh && h.titleZh.trim() ? h.titleZh.trim() : h.title.trim();
      lines.push(`- [${h.feedName}] [${capTitle(display, 96)}](${h.url})`);
    }
  }

  if (input.updates.length > 0) {
    lines.push("", "## 🧬 软件与数据新动态");
    for (const upd of input.updates.slice(0, 5)) {
      const tag = upd.kind === "software" ? "软件发版" : "新数据集";
      const label = upd.url ? `[${upd.title}](${upd.url})` : upd.title;
      lines.push(`- [${tag}] ${label}：${upd.detail}`);
    }
  }

  if (input.risingTrends.length > 0) {
    lines.push("", "## 📈 新兴趋势速览");
    for (const tr of input.risingTrends.slice(0, 4)) {
      const rawRate = Number(tr.growthRate);
      const rate = Number.isFinite(rawRate) ? rawRate : 0;
      const g = rate >= 0 ? `+${rate.toFixed(2)}` : rate.toFixed(2);
      lines.push(`- **${tr.name}**：30天 ${tr.count30d} 篇（G=${g}）`);
    }
  }

  if (input.weeklySummary) {
    const tokK = input.weeklySummary.tokens7d >= 1000
      ? `${(input.weeklySummary.tokens7d / 1000).toFixed(1)}k`
      : String(input.weeklySummary.tokens7d);
    lines.push(`- 近 7 天模型调用 ${input.weeklySummary.calls7d} 次，累计消耗 ${tokK} Tokens`);
  }

  const footer = `[查看完整日报](${base}/daily) · [研究工作台](${base}/my-research) · [科研热点](${base}/hot) · [我的收藏](${base}/starred)`;
  const maxBytes = input.channel === "serverchan" || input.channel === "pushplus"
    ? LONG_CHANNEL_MAX_BYTES
    : WECOM_MAX_MARKDOWN_BYTES;
  return trimBodyKeepingFooter(lines.join("\n"), footer, maxBytes);
}

export function buildWechatChannelRequest(
  channel: WechatChannel,
  env: Record<string, string | undefined>,
  title: string,
  markdown: string,
): { url: string; headers: Record<string, string>; body: string } {
  const headers = { "content-type": "application/json; charset=utf-8" };
  if (channel === "wecom_webhook") {
    const url = (env.WECHAT_WEBHOOK_URL ?? "").trim();
    if (!url.startsWith("https://qyapi.weixin.qq.com/")) {
      throw new Error("Invalid WECHAT_WEBHOOK_URL host");
    }
    return {
      url,
      headers,
      body: JSON.stringify({ msgtype: "markdown", markdown: { content: markdown } }),
    };
  }
  if (channel === "serverchan") {
    const rawKey = (env.WECHAT_SERVERCHAN_SENDKEY ?? "").trim();
    let url: string;
    if (/^https:\/\/(?:sctapi\.ftqq\.com|\d+\.push\.ft07\.com)\//i.test(rawKey)) {
      url = rawKey;
    } else {
      const sc3Match = /^sctp(\d+)t/i.exec(rawKey);
      url = sc3Match
        ? `https://${sc3Match[1]}.push.ft07.com/send/${encodeURIComponent(rawKey)}.send`
        : `https://sctapi.ftqq.com/${encodeURIComponent(rawKey)}.send`;
    }
    return {
      url,
      headers,
      body: JSON.stringify({ title, desp: markdown }),
    };
  }
  const token = (env.WECHAT_PUSHPLUS_TOKEN ?? "").trim();
  return {
    url: "https://www.pushplus.plus/send",
    headers,
    body: JSON.stringify({ token, title, content: markdown, template: "markdown" }),
  };
}
