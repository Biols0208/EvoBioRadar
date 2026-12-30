#!/usr/bin/env python3
"""Read-only IMAP newsletter collector for EvoBioRadar /hot (stdlib only, zero LLM tokens).

Supports:
  - 生物通 (ebiotrade.com)
  - Nature Briefing / Springer Nature (nature.com / springer.com)
  - Science / AAAS (science.org / aaas.org)
  - 领研网 / 科研圈 email digests (linkresearcher.com)
  - bioRxiv / journal eTOC alerts (oup.com, wiley.com, elsevier.com, cell.com, pnas.org, plos.org, nih.gov)
  - Any additional sender listed in EMAIL_HOT_SENDERS

Connects via IMAP4_SSL in read-only mode (never modifies, moves, or deletes emails).
Auto-sends RFC 2971 IMAP ID command required by NetEase 163 / 126 / yeah.net mail servers.
"""

from __future__ import annotations

import argparse
import datetime as dt
import email
import email.header
import email.policy
import email.utils
import html
import imaplib
import json
import os
import re
import socket
import ssl
import sys
import urllib.error
import urllib.parse
import urllib.request
from html.parser import HTMLParser
from typing import Any

USER_AGENT = "EvoBioRadarEmailHot/1.0"
MAX_ITEMS_PER_EMAIL = 25
MAX_ITEMS_PER_BATCH = 80
_IMAP_MONTHS = ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")

# Register RFC 2971 ID command for NetEase 163/126/yeah.net IMAP servers.
if "ID" not in imaplib.Commands:
    imaplib.Commands["ID"] = ("AUTH",)

_DEFAULT_SENDERS: tuple[str, ...] = (
    "scholaralerts-noreply@google.com",
    "google scholar",
    "google 学术",
    "学术搜索快讯",
    "scholar.google",
    "新的相关研究工作",
    "新的结果",
    "新引用",
    "新文章",
    "new articles",
    "new results",
    "new citations",
    "new related research",
    "ebiotrade",
    "linkresearcher",
    "nature.com",
    "springer.com",
    "science.org",
    "aaas.org",
    "biorxiv",
    "cell.com",
    "oup.com",
    "wiley.com",
    "elsevier.com",
    "pnas.org",
    "plos.org",
    "biomedcentral.com",
    "frontiersin.org",
    "nih.gov",
    "ncbi",
    "sciencedaily",
    "eurekalert",
)

_SKIP_LINK_WORDS: tuple[str, ...] = (
    "unsubscribe",
    "opt-out",
    "optout",
    "manage preferences",
    "update preferences",
    "privacy policy",
    "terms of use",
    "terms and conditions",
    "view in browser",
    "view online",
    "view as web page",
    "open in browser",
    "forward to a friend",
    "contact us",
    "help center",
    "copyright",
    "subscribe",
    "follow us",
    "read online",
    "sign in",
    "log in",
    "advertisement",
    "退订",
    "取消订阅",
    "隐私政策",
    "联系我们",
    "在浏览器中查看",
    "网页版",
    "帮助中心",
    "用户协议",
    "关注我们",
    "广告",
    "招聘",
    "诚聘",
    "版权所有",
    "免责声明",
    "速读重点",
    "列出快讯",
    "取消快讯",
    "确认您的订阅",
    "点击本链接确认",
)

_SKIP_URL_PATTERNS: tuple[str, ...] = (
    "mailvalidate.ashx",
    "output=scholaralrtaa",
    "update_op=email_library_add",
    "unsubscribe",
    "optout",
    "opt-out",
    "preferences",
    "privacy",
    "mailto:",
    "javascript:",
    "tel:",
    "twitter.com/",
    "x.com/",
    "facebook.com/",
    "linkedin.com/",
    "instagram.com/",
    "youtube.com/",
    "weibo.com/",
    "zhihu.com/question",
    "doubleclick.net",
    "list-manage.com/unsubscribe",
    "list-manage.com/profile",
)

_CJK_RE = re.compile(r"[\u4e00-\u9fff]")


def decode_mime_header(raw: str | None) -> str:
    if not raw:
        return ""
    parts: list[str] = []
    for chunk, charset in email.header.decode_header(raw):
        if isinstance(chunk, bytes):
            enc = (charset or "utf-8").lower()
            if "gb" in enc:
                enc = "gb18030"
            try:
                parts.append(chunk.decode(enc, errors="replace"))
            except LookupError:
                parts.append(chunk.decode("utf-8", errors="replace"))
        else:
            parts.append(chunk)
    return re.sub(r"\s+", " ", "".join(parts)).strip()


def clean_text(raw: str, max_len: int = 240) -> str:
    text = html.unescape(raw or "")
    text = re.sub(r"\s+", " ", text).strip()
    if len(text) <= max_len:
        return text
    return text[: max_len - 1].rstrip() + "…"


def parse_email_date(msg: email.message.Message) -> str:
    raw = msg.get("Date")
    if raw:
        try:
            parsed = email.utils.parsedate_to_datetime(raw)
            if parsed.tzinfo is None:
                parsed = parsed.replace(tzinfo=dt.timezone.utc)
            return parsed.astimezone(dt.timezone.utc).isoformat().replace("+00:00", "Z")
        except (TypeError, ValueError):
            pass
    return dt.datetime.now(dt.timezone.utc).isoformat().replace("+00:00", "Z")


def extract_body_parts(msg: email.message.Message) -> tuple[str, str]:
    """Return (html_body, plain_body) decoded safely (handling UTF-8 & GB18030)."""
    html_chunks: list[str] = []
    plain_chunks: list[str] = []

    parts = list(msg.walk()) if msg.is_multipart() else [msg]
    for part in parts:
        ctype = (part.get_content_type() or "").lower()
        disp = (part.get("Content-Disposition") or "").lower()
        if "attachment" in disp:
            continue
        if ctype not in ("text/html", "text/plain"):
            continue
        payload = part.get_payload(decode=True)
        if not payload:
            continue
        charset = (part.get_content_charset() or "utf-8").lower()
        if "gb" in charset:
            charset = "gb18030"
        try:
            text = payload.decode(charset, errors="replace")
        except LookupError:
            text = payload.decode("utf-8", errors="replace")
        if ctype == "text/html":
            html_chunks.append(text)
        else:
            plain_chunks.append(text)

    return "\n".join(html_chunks), "\n".join(plain_chunks)


class _AnchorExtractor(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self._skip_depth = 0
        self._in_a = False
        self._href = ""
        self._a_text: list[str] = []
        self._context_buf: list[str] = []
        self.anchors: list[tuple[str, str, str]] = []  # (href, link_text, trailing_snippet)
        self._pending_idx: int | None = None
        self._after_buf: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        t = tag.lower()
        if t in ("script", "style", "head", "noscript"):
            self._skip_depth += 1
            return
        if self._skip_depth > 0:
            return
        if t in ("p", "div", "tr", "li", "br", "h1", "h2", "h3", "h4"):
            self._flush_pending()
            self._context_buf.append(" ")
        if t == "a":
            href = ""
            for k, v in attrs:
                if k.lower() == "href" and v:
                    href = v.strip()
                    break
            if href:
                self._flush_pending()
                self._in_a = True
                self._href = href
                self._a_text = []

    def handle_endtag(self, tag: str) -> None:
        t = tag.lower()
        if t in ("script", "style", "head", "noscript"):
            if self._skip_depth > 0:
                self._skip_depth -= 1
            return
        if self._skip_depth > 0:
            return
        if t == "a" and self._in_a:
            link_text = re.sub(r"\s+", " ", "".join(self._a_text)).strip()
            self._in_a = False
            if self._href and link_text:
                self.anchors.append((self._href, link_text, ""))
                self._pending_idx = len(self.anchors) - 1
                self._after_buf = []
            self._href = ""
            self._a_text = []
        elif t in ("p", "div", "tr", "li", "td"):
            self._flush_pending()

    def handle_data(self, data: str) -> None:
        if self._skip_depth > 0:
            return
        if self._in_a:
            self._a_text.append(data)
        elif self._pending_idx is not None and len("".join(self._after_buf)) < 260:
            self._after_buf.append(data)

    def _flush_pending(self) -> None:
        if self._pending_idx is None:
            return
        snippet = re.sub(r"\s+", " ", "".join(self._after_buf)).strip(" :-|•·\t\r\n")
        href, link_text, _ = self.anchors[self._pending_idx]
        self.anchors[self._pending_idx] = (href, link_text, snippet)
        self._pending_idx = None
        self._after_buf = []

    def finalize(self) -> list[tuple[str, str, str]]:
        self._flush_pending()
        return self.anchors


def _is_good_article_link(url: str, title: str) -> bool:
    if not re.match(r"^https?://", url, re.IGNORECASE):
        return False
    low_url = url.lower()
    low_title = title.lower().strip()
    if any(p in low_url for p in _SKIP_URL_PATTERNS):
        return False
    if any(w in low_title for w in _SKIP_LINK_WORDS):
        return False
    if re.search(r"\.(png|jpg|jpeg|gif|svg|webp|css|js)(?:$|\?)", low_url):
        return False
    has_cjk = bool(_CJK_RE.search(title))
    if has_cjk:
        return len(title) >= 8
    return len(title) >= 24 and " " in title


def extract_articles_from_html(html_body: str, limit: int = MAX_ITEMS_PER_EMAIL) -> list[dict[str, str | None]]:
    parser = _AnchorExtractor()
    try:
        parser.feed(html_body)
        anchors = parser.finalize()
    except Exception:
        return []

    items: list[dict[str, str | None]] = []
    seen_urls: set[str] = set()
    seen_titles: set[str] = set()
    for href, link_text, snippet in anchors:
        title = clean_text(link_text, 190)
        url = href.strip()
        if not _is_good_article_link(url, title):
            continue
        url_key = re.sub(r"#.*$", "", url)
        title_key = title.lower()
        if url_key in seen_urls or title_key in seen_titles:
            continue
        seen_urls.add(url_key)
        seen_titles.add(title_key)
        summary = clean_text(snippet, 240) if snippet and len(snippet) >= 12 and snippet.lower() != title_key else None
        items.append({"title": title, "url": url, "summary": summary})
        if len(items) >= limit:
            break
    return items


def extract_articles_from_plain(subject: str, plain_body: str) -> list[dict[str, str | None]]:
    urls = re.findall(r"https?://[^\s<>\"')\]]+", plain_body or "")
    good_url = next((u.rstrip(".,;)") for u in urls if not any(p in u.lower() for p in _SKIP_URL_PATTERNS)), None)
    if not good_url:
        return []
    title = clean_text(subject, 190)
    if not title:
        return []
    snippet = clean_text(re.sub(r"https?://\S+", " ", plain_body), 240)
    return [{"title": title, "url": good_url, "summary": snippet or None}]


def unwrap_google_scholar_url(raw_url: str) -> str:
    """Extract the real publisher/DOI/preprint URL from a Google Scholar redirect link."""
    url = (raw_url or "").strip()
    if not url:
        return ""
    try:
        parsed = urllib.parse.urlparse(url)
    except Exception:
        return url
    host = (parsed.hostname or "").lower()
    if "scholar.google." in host and "scholar_url" in parsed.path:
        qs = urllib.parse.parse_qs(parsed.query)
        target = (qs.get("url") or qs.get("q") or [""])[0].strip()
        if target and re.match(r"^https?://", target, re.IGNORECASE):
            return target
    return url


def _scholar_topic_from_subject(subject: str) -> str:
    s = (subject or "").strip()
    while True:
        cleaned = re.sub(r"^(?:fwd|fw|re|转发|答复|回复)\s*[:：]\s*", "", s, flags=re.IGNORECASE).strip()
        if cleaned == s:
            break
        s = cleaned
    s = re.sub(
        r"\s*[-–—:]\s*(new articles|new results|new citations|new related research|新的相关研究工作|新的结果|新文章|新引用|新相关研究).*$",
        "",
        s,
        flags=re.IGNORECASE,
    )
    return clean_text(s, 60)


_SCHOLAR_SKIP_SUBSTR: tuple[str, ...] = (
    "scholar_alerts",
    "scholar.google.",
    "accounts.google.",
    "support.google.",
    "myaccount.google.",
    "output=scholaralrtaa",
    "update_op=email_library_add",
    "cancel alert",
    "list my alerts",
    "create alert",
    "manage alerts",
    "edit alert",
    "unsubscribe",
    "速读重点",
    "列出快讯",
    "取消快讯",
    "取消订阅",
    "管理快讯",
    "列出我的快讯",
    "创建快讯",
)


def extract_google_scholar_articles(
    html_body: str,
    subject: str,
    limit: int = MAX_ITEMS_PER_EMAIL,
) -> list[dict[str, str | None]]:
    parser = _AnchorExtractor()
    try:
        parser.feed(html_body)
        anchors = parser.finalize()
    except Exception:
        return []

    topic = _scholar_topic_from_subject(subject)
    items: list[dict[str, str | None]] = []
    seen_urls: set[str] = set()
    seen_titles: set[str] = set()

    for href, link_text, snippet in anchors:
        title = clean_text(link_text, 190)
        title = re.sub(r"^\s*\[(?:PDF|HTML|BOOK|CITATION)\]\s*", "", title, flags=re.IGNORECASE).strip()
        if not title:
            continue
        low_title = title.lower()
        if low_title in ("save", "保存", "pdf", "html", "full view", "cited by", "all versions"):
            continue
        if any(s in low_title for s in _SCHOLAR_SKIP_SUBSTR):
            continue

        real_url = unwrap_google_scholar_url(href)
        if not re.match(r"^https?://", real_url, re.IGNORECASE):
            continue
        low_url = real_url.lower()
        if any(p in low_url for p in _SCHOLAR_SKIP_SUBSTR):
            continue
        if not _is_good_article_link(real_url, title):
            continue

        url_key = re.sub(r"#.*$", "", real_url)
        if url_key in seen_urls or low_title in seen_titles:
            continue
        seen_urls.add(url_key)
        seen_titles.add(low_title)

        cleaned_snippet = clean_text(snippet, 220) if snippet and len(snippet) >= 8 and snippet.lower() != low_title else ""
        if topic and cleaned_snippet:
            summary = clean_text(f"[Scholar: {topic}] {cleaned_snippet}", 260)
        elif topic:
            summary = f"[Scholar: {topic}]"
        else:
            summary = cleaned_snippet or None

        items.append({"title": title, "url": real_url, "summary": summary})
        if len(items) >= limit:
            break
    return items


def classify_sender(from_header: str, subject: str, body_hint: str = "") -> dict[str, str]:
    """Map sender/subject (plus forwarded body hint) into a clean /hot virtual feed."""
    low = f"{from_header} {subject} {body_hint[:2500]}".lower()
    if (
        "scholaralerts" in low
        or "google scholar" in low
        or "google 学术" in low
        or "学术搜索快讯" in low
        or "scholar.google." in low
        or "新的相关研究工作" in low
    ):
        return {"feedId": "email-google-scholar", "feedName": "Google Scholar · 学术提醒", "lang": "en", "filterMode": "all"}
    head_low = f"{from_header} {subject}".lower()
    if "ebiotrade" in head_low or "生物通" in from_header or "生物通" in subject:
        return {"feedId": "email-ebiotrade", "feedName": "生物通 · 邮件订阅", "lang": "zh", "filterMode": "light"}
    if "linkresearcher" in head_low or "领研" in from_header or "领研" in subject or "科研圈" in subject:
        return {"feedId": "email-linkresearcher", "feedName": "领研网 · 邮件订阅", "lang": "zh", "filterMode": "keyword"}
    if "nature.com" in head_low or "nature briefing" in head_low or "springer" in head_low:
        return {"feedId": "email-nature-briefing", "feedName": "Nature Briefing · 邮件", "lang": "en", "filterMode": "keyword"}
    if "science.org" in head_low or "aaas.org" in head_low:
        return {"feedId": "email-science-alert", "feedName": "Science · 邮件订阅", "lang": "en", "filterMode": "keyword"}
    if any(k in head_low for k in ("biorxiv", "cell.com", "oup.com", "wiley.com", "elsevier.com", "pnas.org", "plos.org", "nih.gov", "ncbi", "etoc", "table of contents")):
        return {"feedId": "email-journal-etoc", "feedName": "期刊 eTOC · 邮件订阅", "lang": "en", "filterMode": "light"}

    addr = email.utils.parseaddr(from_header)[1] or ""
    domain = addr.split("@")[-1].lower() if "@" in addr else "newsletter"
    slug = re.sub(r"[^a-z0-9]+", "-", domain).strip("-")[:36] or "newsletter"
    is_zh = bool(_CJK_RE.search(f"{from_header} {subject}"))
    label_domain = re.sub(r"^mail\.|^news\.|^alerts?\.", "", domain) or "自定义"
    return {
        "feedId": f"email-{slug}",
        "feedName": f"{label_domain} · 邮件",
        "lang": "zh" if is_zh else "en",
        "filterMode": "keyword",
    }


_KNOWN_FEED_IDS: frozenset[str] = frozenset({
    "email-google-scholar",
    "email-ebiotrade",
    "email-linkresearcher",
    "email-nature-briefing",
    "email-science-alert",
    "email-journal-etoc",
})

_FWD_SUBJECT_RE = re.compile(r"^(?:fwd|fw|转发)\s*[:：]", re.IGNORECASE)


def sender_matches_filter(from_header: str, subject: str, allowed_patterns: list[str]) -> bool:
    hay = f"{from_header} {subject}".lower()
    if any(p.lower() in hay for p in allowed_patterns if p.strip()):
        return True
    # Allow manually forwarded emails (e.g. from Gmail) so body classification can detect Scholar Alerts.
    return bool(_FWD_SUBJECT_RE.match((subject or "").strip()))


def parse_email_message(msg: email.message.Message) -> tuple[dict[str, str], list[dict[str, str | None]]]:
    subject = decode_mime_header(msg.get("Subject"))
    from_header = decode_mime_header(msg.get("From"))
    published_at = parse_email_date(msg)
    html_body, plain_body = extract_body_parts(msg)
    body_hint = f"{html_body[:3000]}\n{plain_body[:3000]}"
    feed = classify_sender(from_header, subject, body_hint=body_hint)

    # Guardrail: unrelated manually forwarded personal emails must not be ingested.
    if _FWD_SUBJECT_RE.match((subject or "").strip()) and feed["feedId"] not in _KNOWN_FEED_IDS:
        return feed, []

    if feed["feedId"] == "email-google-scholar" and html_body:
        extracted = extract_google_scholar_articles(html_body, subject)
    else:
        extracted = extract_articles_from_html(html_body) if html_body else []
    if not extracted:
        extracted = extract_articles_from_plain(subject, plain_body)

    items: list[dict[str, str | None]] = []
    for entry in extracted:
        items.append(
            {
                "title": entry["title"],
                "url": entry["url"],
                "summary": entry["summary"],
                "publishedAt": published_at,
            }
        )
    return feed, items


def send_imap_id_if_supported(conn: imaplib.IMAP4_SSL) -> None:
    try:
        conn._simple_command("ID", '("name" "EvoBioRadar" "version" "1.0" "vendor" "EvoBioRadar")')
    except Exception:
        pass


def push_hot_feed_batch(
    feed: dict[str, str],
    items: list[dict[str, str | None]],
    *,
    api_base: str,
    token: str,
    dry_run: bool,
) -> tuple[int, int]:
    if not items:
        return 0, 0
    if dry_run:
        print(f"[{feed['feedId']}] DRY RUN ({feed['feedName']}): {len(items)} items")
        for it in items[:5]:
            print(f"  - {it['title']} -> {it['url']}")
        return len(items), 0

    endpoint = f"{api_base.rstrip('/')}/api/site/evobio/hot-news/ingest"
    headers = {"Content-Type": "application/json", "User-Agent": USER_AGENT}
    if len(token) >= 16:
        headers["Authorization"] = f"Bearer {token}"

    kept_total = 0
    skipped_total = 0
    for i in range(0, len(items), MAX_ITEMS_PER_BATCH):
        chunk = items[i : i + MAX_ITEMS_PER_BATCH]
        payload = json.dumps(
            {
                "feedId": feed["feedId"],
                "feedName": feed["feedName"],
                "lang": feed["lang"],
                "filterMode": feed["filterMode"],
                "items": chunk,
            },
            ensure_ascii=False,
        ).encode("utf-8")
        req = urllib.request.Request(endpoint, data=payload, headers=headers, method="POST")
        try:
            with urllib.request.urlopen(req, timeout=30) as resp:
                data = json.loads(resp.read().decode("utf-8"))
                kept_total += int(data.get("kept", 0))
                skipped_total += int(data.get("skipped", 0))
        except urllib.error.HTTPError as exc:
            body = exc.read().decode("utf-8", errors="replace")[:200]
            print(f"[{feed['feedId']}] Ingest failed ({exc.code}): {body}", file=sys.stderr)
        except Exception as exc:
            print(f"[{feed['feedId']}] Ingest error: {exc}", file=sys.stderr)
    return kept_total, skipped_total


def parse_args() -> argparse.Namespace:
    p = argparse.ArgumentParser(description="Read-only IMAP newsletter collector for EvoBioRadar /hot")
    p.add_argument("--days", type=int, default=int(os.environ.get("EMAIL_HOT_DAYS", "3")), help="Look back N days")
    p.add_argument("--folder", default=os.environ.get("EMAIL_HOT_IMAP_FOLDER", "INBOX"), help="IMAP folder name")
    p.add_argument("--senders", default=os.environ.get("EMAIL_HOT_SENDERS", ""), help="Extra comma-separated sender keywords")
    p.add_argument("--api-base", default=os.environ.get("EVOBIORADAR_API_URL", "http://localhost:3000"))
    p.add_argument("--dry-run", action="store_true", help="Print parsed items without pushing to API")
    return p.parse_args()


class ProxiedIMAP4_SSL(imaplib.IMAP4_SSL):
    """IMAP4_SSL tunneled through an HTTP CONNECT proxy (stdlib only, ideal for Gmail IMAP)."""

    def __init__(self, host: str, port: int, proxy_url: str, timeout: float = 25.0) -> None:
        self._proxy_url = proxy_url
        self._connect_timeout = timeout
        super().__init__(host=host, port=port, ssl_context=ssl.create_default_context(), timeout=timeout)

    def _create_socket(self, timeout: float | None = None):  # type: ignore[override]
        parsed = urllib.parse.urlparse(self._proxy_url)
        proxy_host = parsed.hostname
        proxy_port = parsed.port or (443 if parsed.scheme == "https" else 8080)
        if not proxy_host:
            raise OSError(f"Invalid proxy URL: {self._proxy_url}")
        sock = socket.create_connection((proxy_host, proxy_port), timeout or self._connect_timeout)
        auth_header = ""
        if parsed.username:
            import base64

            creds = f"{urllib.parse.unquote(parsed.username)}:{urllib.parse.unquote(parsed.password or '')}"
            auth_header = f"Proxy-Authorization: Basic {base64.b64encode(creds.encode('utf-8')).decode('ascii')}\r\n"
        req = f"CONNECT {self.host}:{self.port} HTTP/1.1\r\nHost: {self.host}:{self.port}\r\n{auth_header}\r\n"
        sock.sendall(req.encode("ascii"))
        resp = b""
        while b"\r\n\r\n" not in resp and len(resp) < 8192:
            chunk = sock.recv(1024)
            if not chunk:
                break
            resp += chunk
        status_line = resp.split(b"\r\n", 1)[0].decode("latin1", errors="replace")
        if " 200 " not in status_line:
            sock.close()
            raise OSError(f"HTTP proxy CONNECT failed: {status_line}")
        return self.ssl_context.wrap_socket(sock, server_hostname=self.host)


def open_imap_connection(host: str, port: int, proxy_url: str = "") -> imaplib.IMAP4_SSL:
    clean_proxy = (proxy_url or "").strip()
    if clean_proxy and clean_proxy.lower().startswith(("http://", "https://")):
        return ProxiedIMAP4_SSL(host, port, clean_proxy)
    return imaplib.IMAP4_SSL(host, port, timeout=25.0)


def push_scholar_items_to_papers(
    items: list[dict[str, str | None]],
    *,
    api_base: str,
    token: str,
    dry_run: bool,
) -> int:
    if not items or len(token) < 16 or dry_run:
        return 0
    endpoint = f"{api_base.rstrip('/')}/api/ingest/items"
    headers = {
        "Content-Type": "application/json",
        "Authorization": f"Bearer {token}",
        "User-Agent": USER_AGENT,
    }
    pushed = 0
    for i in range(0, len(items), 40):
        chunk = items[i : i + 40]
        payload = json.dumps(
            {
                "sourceId": "external-google-scholar",
                "sourceName": "Google Scholar 邮件提醒",
                "items": [
                    {
                        "url": it["url"],
                        "title": it["title"],
                        "summary": it.get("summary"),
                        "publishedAt": it.get("publishedAt"),
                        "tags": ["Google Scholar", "学术提醒"],
                    }
                    for it in chunk
                ],
            },
            ensure_ascii=False,
        ).encode("utf-8")
        req = urllib.request.Request(endpoint, data=payload, headers=headers, method="POST")
        try:
            with urllib.request.urlopen(req, timeout=30) as resp:
                resp.read()
                pushed += len(chunk)
        except Exception as exc:
            print(f"[email-google-scholar] Paper ingest skipped: {exc}", file=sys.stderr)
    return pushed


def collect_mailbox(
    *,
    label: str,
    host: str,
    port: int,
    user: str,
    password: str,
    folder: str,
    days: int,
    allowed_senders: list[str],
    proxy_url: str = "",
) -> tuple[dict[str, tuple[dict[str, str], list[dict[str, str | None]]]], int, int]:
    since_dt = dt.date.today() - dt.timedelta(days=max(1, days))
    since_str = f"{since_dt.day:02d}-{_IMAP_MONTHS[since_dt.month - 1]}-{since_dt.year}"
    proxy_note = f" via proxy" if proxy_url else ""
    print(f"[{label}] Connecting {host}:{port} folder={folder} since={since_str}{proxy_note} (read-only)...")
    conn = open_imap_connection(host, port, proxy_url)
    grouped: dict[str, tuple[dict[str, str], list[dict[str, str | None]]]] = {}
    scanned = 0
    matched_emails = 0

    try:
        conn.login(user, password)
        if any(d in host.lower() for d in ("163.com", "126.com", "yeah.net")):
            send_imap_id_if_supported(conn)

        status, _ = conn.select(folder, readonly=True)
        if status != "OK":
            print(f"[{label}] Failed to open folder {folder!r}", file=sys.stderr)
            return grouped, scanned, matched_emails

        status, data = conn.search(None, f'(SINCE "{since_str}")')
        if status != "OK" or not data or not data[0]:
            print(f"[{label}] No emails found in lookback window.")
            return grouped, scanned, matched_emails

        msg_ids = data[0].split()[-120:]
        for mid in reversed(msg_ids):
            scanned += 1
            h_status, h_data = conn.fetch(mid, "(BODY.PEEK[HEADER.FIELDS (FROM SUBJECT DATE)])")
            if h_status != "OK" or not h_data or not h_data[0] or not isinstance(h_data[0], tuple):
                continue
            hdr_msg = email.message_from_bytes(h_data[0][1])
            from_hdr = decode_mime_header(hdr_msg.get("From"))
            subj_hdr = decode_mime_header(hdr_msg.get("Subject"))
            if not sender_matches_filter(from_hdr, subj_hdr, allowed_senders):
                continue

            f_status, f_data = conn.fetch(mid, "(BODY.PEEK[])")
            if f_status != "OK" or not f_data or not f_data[0] or not isinstance(f_data[0], tuple):
                continue
            full_msg = email.message_from_bytes(f_data[0][1])
            feed, items = parse_email_message(full_msg)
            if not items:
                continue
            matched_emails += 1
            if feed["feedId"] not in grouped:
                grouped[feed["feedId"]] = (feed, [])
            grouped[feed["feedId"]][1].extend(items)
    finally:
        try:
            conn.logout()
        except Exception:
            pass
    return grouped, scanned, matched_emails


def main() -> int:
    args = parse_args()
    host = os.environ.get("EMAIL_HOT_IMAP_HOST", "").strip()
    port = int(os.environ.get("EMAIL_HOT_IMAP_PORT", "993"))
    user = os.environ.get("EMAIL_HOT_IMAP_USER", "").strip()
    password = os.environ.get("EMAIL_HOT_IMAP_PASS", "").strip()
    default_proxy = os.environ.get("EMAIL_IMAP_PROXY", "").strip()

    gmail_user = os.environ.get("GMAIL_SCHOLAR_IMAP_USER", "").strip()
    gmail_pass = os.environ.get("GMAIL_SCHOLAR_IMAP_PASS", "").strip()
    gmail_host = os.environ.get("GMAIL_SCHOLAR_IMAP_HOST", "imap.gmail.com").strip() or "imap.gmail.com"
    gmail_port = int(os.environ.get("GMAIL_SCHOLAR_IMAP_PORT", "993"))
    gmail_folder = os.environ.get("GMAIL_SCHOLAR_IMAP_FOLDER", "INBOX").strip() or "INBOX"
    gmail_proxy = os.environ.get("GMAIL_SCHOLAR_PROXY", "").strip() or default_proxy
    scholar_to_papers = os.environ.get("GOOGLE_SCHOLAR_INGEST_PAPERS", "false").strip().lower() == "true"

    token = os.environ.get("INGEST_TOKEN", "").strip()
    has_primary = bool(host and user and password)
    has_gmail = bool(gmail_user and gmail_pass)

    if not has_primary and not has_gmail:
        print("[email-hot] Neither EMAIL_HOT_IMAP_* nor GMAIL_SCHOLAR_IMAP_* configured; skipping.")
        return 0

    merged: dict[str, tuple[dict[str, str], list[dict[str, str | None]]]] = {}
    total_scanned = 0
    total_matched = 0

    if has_primary:
        extra_senders = [s.strip() for s in args.senders.split(",") if s.strip()]
        allowed = list(dict.fromkeys([*_DEFAULT_SENDERS, *extra_senders]))
        try:
            g, s, m = collect_mailbox(
                label="email-hot",
                host=host,
                port=port,
                user=user,
                password=password,
                folder=args.folder,
                days=args.days,
                allowed_senders=allowed,
                proxy_url=default_proxy if "gmail" in host.lower() else "",
            )
            total_scanned += s
            total_matched += m
            for fid, (feed, items) in g.items():
                if fid not in merged:
                    merged[fid] = (feed, [])
                merged[fid][1].extend(items)
        except Exception as exc:
            print(f"[email-hot] Primary mailbox error: {exc}", file=sys.stderr)

    if has_gmail:
        gmail_extra = [s.strip() for s in os.environ.get("GMAIL_SCHOLAR_EXTRA_SENDERS", "").split(",") if s.strip()]
        gmail_allowed = list(dict.fromkeys(["scholaralerts-noreply@google.com", "google scholar", "scholar.google", *gmail_extra]))
        try:
            g, s, m = collect_mailbox(
                label="gmail-scholar",
                host=gmail_host,
                port=gmail_port,
                user=gmail_user,
                password=gmail_pass,
                folder=gmail_folder,
                days=args.days,
                allowed_senders=gmail_allowed,
                proxy_url=gmail_proxy,
            )
            total_scanned += s
            total_matched += m
            for fid, (feed, items) in g.items():
                if fid not in merged:
                    merged[fid] = (feed, [])
                merged[fid][1].extend(items)
        except Exception as exc:
            print(f"[gmail-scholar] Gmail IMAP error: {exc}", file=sys.stderr)

    total_kept = 0
    for feed, items in merged.values():
        kept, skipped = push_hot_feed_batch(feed, items, api_base=args.api_base, token=token, dry_run=args.dry_run)
        total_kept += kept
        if not args.dry_run:
            print(f"[email-hot] {feed['feedName']}: pushed={len(items)} kept={kept} skipped={skipped}")
        if feed["feedId"] == "email-google-scholar" and scholar_to_papers:
            paper_pushed = push_scholar_items_to_papers(items, api_base=args.api_base, token=token, dry_run=args.dry_run)
            if paper_pushed:
                print(f"[gmail-scholar] Forwarded {paper_pushed} items to main paper library")

    print(f"[email-hot] Done: scanned={total_scanned} matched_emails={total_matched} kept={total_kept}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
