// Pure, zero-DB, zero-network WeChat daily digest formatting and channel builders.
// Supports WeCom group robot webhook, ServerChan (SCT / sc3 sctp), and PushPlus.

export type WechatChannel = "wecom_webhook" | "serverchan" | "pushplus";

export interface WechatDigestInput {
  date: string;
  siteUrl: string;
  mustRead: Array<{
    id: string;
    title: string;
    sourceName: string;
    journal?: string | null;
    score: number | null;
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
}

const MAX_MARKDOWN_BYTES = 3800;

function trimToUtf8Bytes(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
  const suffix = "\n\n...(内容过长已截断，请打开网页查看完整日报)";
  const budget = Math.max(200, maxBytes - Buffer.byteLength(suffix, "utf8"));
  let out = "";
  let used = 0;
  for (const ch of text) {
    const chBytes = Buffer.byteLength(ch, "utf8");
    if (used + chBytes > budget) break;
    out += ch;
    used += chBytes;
  }
  return `${out.trimEnd()}${suffix}`;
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

export function buildWechatDigestMarkdown(input: WechatDigestInput): string {
  const base = input.siteUrl.replace(/\/+$/, "");
  const lines: string[] = [`# EvoBioRadar 科研早报 · ${input.date}`, ""];

  lines.push("## 今日必读");
  if (input.mustRead.length === 0) {
    lines.push("- 暂无新增高分论文");
  } else {
    for (const [idx, item] of input.mustRead.slice(0, 5).entries()) {
      const venue = item.journal || item.sourceName;
      const numericScore = item.score !== null && item.score !== undefined ? Number(item.score) : NaN;
      const score = Number.isFinite(numericScore) ? ` · ${Math.round(numericScore)}分` : "";
      lines.push(`${idx + 1}. [${item.title}](${base}/items/${encodeURIComponent(item.id)})（${venue}${score}）`);
      if (item.reason?.trim()) {
        lines.push(`   > ${item.reason.trim().replace(/\s+/g, " ").slice(0, 80)}`);
      }
    }
  }

  if (input.myResearch.length > 0) {
    lines.push("", "## 我的研究高相关");
    for (const item of input.myResearch.slice(0, 4)) {
      const label = STRATEGY_ZH[item.strategy] ?? item.strategy;
      lines.push(`- [${label}] [${item.title}](${base}/items/${encodeURIComponent(item.id)})（相关 ${item.relevanceScore}）`);
    }
  }

  if (input.updates.length > 0) {
    lines.push("", "## 软件与数据更新");
    for (const upd of input.updates.slice(0, 5)) {
      const tag = upd.kind === "software" ? "软件" : "数据";
      const label = upd.url ? `[${upd.title}](${upd.url})` : upd.title;
      lines.push(`- [${tag}] ${label}：${upd.detail}`);
    }
  }

  if (input.risingTrends.length > 0) {
    lines.push("", "## 新兴趋势速览");
    for (const tr of input.risingTrends.slice(0, 4)) {
      const rawRate = Number(tr.growthRate);
      const rate = Number.isFinite(rawRate) ? rawRate : 0;
      const g = rate >= 0 ? `+${rate.toFixed(2)}` : rate.toFixed(2);
      lines.push(`- **${tr.name}**：30天 ${tr.count30d} 篇（G=${g}）`);
    }
  }

  lines.push("", `[查看完整日报](${base}/daily) · [我的收藏](${base}/starred) · [科研趋势](${base}/trends)`);
  return trimToUtf8Bytes(lines.join("\n"), MAX_MARKDOWN_BYTES);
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
