// WeChat OA & general web DOM cleaner using cheerio + engine's bodyToMarkdown (sanitize-html + turndown).
// Properly reconstructs WeChat .code-snippet__fix code blocks, removes line-number columns & QR/promo noise,
// promotes lazy data-src images, and preserves GFM tables without adding any npm dependencies.
import * as cheerio from "cheerio";
import { bodyToMarkdown } from "@aihot/backend/content/markdown";
import { parseWechatArticleHtml, type ParsedWechatArticle } from "./clips-math.ts";

const NOISE_SELECTOR = [
  "script",
  "style",
  "noscript",
  "iframe",
  "svg",
  ".code-snippet__line-index",
  "#js_pc_qr_code",
  "#js_tags",
  ".qr_code_pc",
  ".reward_area",
  ".like_area",
  ".original_area_primary",
  ".mp_profile_iframe_wrp",
  "mp-common-mpaudio",
  "mp-common-profile",
  "mp-style-type",
].join(", ");

const WEB_NOISE_SELECTOR = [
  "nav",
  "header",
  "footer",
  "aside",
  "form",
  "button",
  '[role="navigation"]',
  '[role="banner"]',
  '[role="contentinfo"]',
  '[role="complementary"]',
  ".sidebar",
  "#sidebar",
  ".comments",
  "#comments",
  ".comment-respond",
  ".related-posts",
  ".related-articles",
  ".share-buttons",
  ".social-share",
  ".social-links",
  ".newsletter",
  ".cookie-banner",
  ".ad",
  ".ads",
  ".advertisement",
  ".breadcrumb",
  ".breadcrumbs",
  ".pagination",
  ".nav-links",
].join(", ");

const WEB_ARTICLE_SELECTORS = [
  "article",
  '[itemprop="articleBody"]',
  ".article-content",
  ".article-body",
  ".entry-content",
  ".post-content",
  ".post-body",
  ".story-body",
  "#content1",
  "#artibody",
  "#zoom",
  "main",
];

const PROMO_TAIL_RE = /^(?:点击蓝字关注|扫码关注|点赞|在看|分享|往期推荐|精选文章|长按识别二维码|欢迎关注|阅读原文)/;
const HEADING_PREFIX_RE = /^(?:[一二三四五六七八九十]+[、.．]|0?[1-9][、.．]|\d+\.\d+\s|Part\s*\d+|Step\s*\d+)/i;
const END_PUNCT_RE = /[。，；：.,;:!?！？]$/;
const LARGE_FONT_STYLE_RE = /font-size\s*:\s*(?:1[7-9]|2\d)(?:\.\d+)?px/i;
const BOLD_STYLE_RE = /font-weight\s*:\s*(?:bold|[6-9]00)/i;

export function extractWechatArticleDom(html: string, url: string): ParsedWechatArticle {
  const base = parseWechatArticleHtml(html, url);
  const isWechat = /mp\.weixin\.qq\.com/i.test(url);

  try {
    const $ = cheerio.load(html);
    let root = isWechat ? $("#js_content").first() : $();
    if (!isWechat) {
      for (const sel of WEB_ARTICLE_SELECTORS) {
        const candidate = $(sel).first();
        if (candidate.length && candidate.text().replace(/\s+/g, " ").trim().length >= 180) {
          root = candidate;
          break;
        }
      }
      if (!root.length) root = $("article, main").first();
    }
    if (!root.length) root = $("body").first();
    if (!root.length) return base;

    // 1. Remove WeChat chrome, scripts, SVGs, line-number columns, and profile widgets
    root.find(NOISE_SELECTOR).remove();
    if (!isWechat) {
      root.find(WEB_NOISE_SELECTOR).remove();
      root.find("a[href]").each((_, el) => {
        const a = $(el);
        const rawHref = (a.attr("href") || "").trim();
        if (!rawHref || /^(?:#|javascript:|mailto:|data:)/i.test(rawHref)) return;
        try {
          a.attr("href", new URL(rawHref, url).href);
        } catch {
          // Leave malformed href untouched.
        }
      });
    }

    // 2. Reconstruct WeChat code blocks (.code-snippet__fix / .code-snippet) -> <pre><code class="language-...">
    root.find(".code-snippet__fix, .code-snippet").each((_, el) => {
      const box = $(el);
      box.find(".code-snippet__line-index").remove();
      const rawLang = (box.attr("data-lang") || box.find("[data-lang]").first().attr("data-lang") || "").trim();
      const safeLang = rawLang.replace(/[^a-zA-Z0-9_-]/g, "").toLowerCase();

      const codeLines: string[] = [];
      const codeEls = box.find("code");
      if (codeEls.length > 0) {
        codeEls.each((__, cel) => {
          const cloned = $(cel).clone();
          cloned.find("br").replaceWith("\n");
          codeLines.push(cloned.text());
        });
      } else {
        const cloned = box.find("pre").first().clone();
        if (cloned.length) {
          cloned.find("br").replaceWith("\n");
          codeLines.push(cloned.text());
        } else {
          const fallback = box.clone();
          fallback.find("br").replaceWith("\n");
          codeLines.push(fallback.text());
        }
      }
      const codeText = codeLines.join("\n").replace(/\r\n/g, "\n").replace(/\n+$/, "");
      if (!codeText.trim()) {
        box.remove();
        return;
      }
      const pre = $("<pre></pre>");
      const code = $("<code></code>");
      if (safeLang) code.addClass(`language-${safeLang}`);
      code.text(codeText);
      pre.append(code);
      box.replaceWith(pre);
    });

    // 3. Promote lazy-loaded images (data-src / data-original) and drop 1x1 trackers
    root.find("img").each((_, el) => {
      const img = $(el);
      const src = (img.attr("data-src") || img.attr("data-original") || img.attr("src") || "").trim();
      const w = Number(img.attr("width") || 0);
      const h = Number(img.attr("height") || 0);
      if (
        !src
        || /^data:image\/svg\+xml/i.test(src)
        || (w > 0 && w <= 2)
        || (h > 0 && h <= 2)
      ) {
        img.remove();
        return;
      }
      let resolvedSrc = src;
      if (!isWechat && !/^data:/i.test(src)) {
        try {
          resolvedSrc = new URL(src, url).href;
        } catch {
          resolvedSrc = src;
        }
      }
      img.attr("src", resolvedSrc);
      if (!img.attr("alt")) img.attr("alt", "image");
    });

    // 4. Remove empty spacer blocks and promote standalone WeChat bold/large pseudo-headings to <h3>
    if (isWechat) {
      root.find("p, section").each((_, el) => {
        const node = $(el);
        if (node.find("img, pre, table, video, audio").length > 0) return;
        const cleaned = node.text().replace(/[\u200B-\u200D\uFEFF\u00A0\s]+/g, "");
        if (!cleaned) node.remove();
      });

      root.find("p, section").each((_, el) => {
        const node = $(el);
        // Only transform leaf-like blocks (no nested block children, media, tables, or links)
        if (node.find("p, section, div, h1, h2, h3, h4, img, table, pre, a, ul, ol, blockquote").length > 0) return;
        const text = node.text().replace(/[\u200B-\u200D\uFEFF\u00A0]+/g, " ").replace(/\s+/g, " ").trim();
        if (text.length < 3 || text.length > 44 || END_PUNCT_RE.test(text)) return;

        const strongChildren = node.children("strong, b");
        const isAllBold = strongChildren.length === 1
          && strongChildren.first().text().replace(/[\u200B-\u200D\uFEFF\u00A0]+/g, " ").replace(/\s+/g, " ").trim() === text;
        const styleAttr = `${node.attr("style") || ""} ${node.find("[style]").first().attr("style") || ""}`;
        const hasLargeOrBoldStyle = LARGE_FONT_STYLE_RE.test(styleAttr) || BOLD_STYLE_RE.test(styleAttr);
        const hasHeadingPrefix = HEADING_PREFIX_RE.test(text);

        if (isAllBold || hasLargeOrBoldStyle || hasHeadingPrefix) {
          const h3 = $("<h3></h3>");
          h3.text(text);
          node.replaceWith(h3);
        }
      });
    }

    // 5. Trim obvious short WeChat promo paragraphs at the very end
    if (isWechat) {
      const blocks = root.find("p, section").toArray();
      for (let i = blocks.length - 1; i >= Math.max(0, blocks.length - 6); i--) {
        const node = $(blocks[i]!);
        if (node.find("img, pre, table").length > 0) continue;
        const txt = node.text().replace(/\s+/g, " ").trim();
        if (txt.length > 0 && txt.length <= 36 && PROMO_TAIL_RE.test(txt)) {
          node.remove();
        }
      }
    }

    const innerHtml = root.html() ?? "";
    const md = bodyToMarkdown(innerHtml, url)
      .replace(/\r/g, "")
      .replace(/[\u200B-\u200D\uFEFF]/g, "")
      .replace(/\*\*\s*\*\*/g, "")
      .replace(/(?<!\*)\*{3,}(?!\*)/g, "**")
      .replace(/([^\n])\n(!\[[^\]]*\]\([^)]+\))/g, "$1\n\n$2")
      .replace(/(!\[[^\]]*\]\([^)]+\))\n([^\n])/g, "$1\n\n$2")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim()
      .slice(0, 80_000);

    const contentMd = md && md.length >= 20 ? md : base.contentMd;
    const summary = base.summary || (
      contentMd
        ? contentMd.replace(/```[\s\S]*?```/g, " ").replace(/!\[[^\]]*\]\([^)]+\)/g, "").replace(/[#>*`|_-]/g, " ").replace(/\s+/g, " ").trim().slice(0, 220)
        : null
    );

    return {
      ...base,
      summary,
      contentMd,
    };
  } catch {
    return base;
  }
}
