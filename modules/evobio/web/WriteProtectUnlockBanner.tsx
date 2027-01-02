// Lightweight unlock banner shown ONLY when EVOBIO_WRITE_PROTECT=true.
// Completely invisible on default local/Tailscale免密 setups.
import { useEffect, useState, type FormEvent } from "react";
import { readJsonSafe } from "./client-utils";

export function WriteProtectUnlockBanner({
  initialLocked = false,
  onUnlocked,
}: {
  initialLocked?: boolean;
  onUnlocked?: () => void;
}) {
  const [state, setState] = useState<{ loaded: boolean; protected: boolean; authorized: boolean }>({
    loaded: initialLocked,
    protected: initialLocked,
    authorized: false,
  });
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/site/evobio/write-session", { headers: { Accept: "application/json" } })
      .then((res) => readJsonSafe<{ protected?: boolean; authorized?: boolean }>(res))
      .then((json) => {
        if (cancelled || !json) return;
        setState({
          loaded: true,
          protected: Boolean(json.protected),
          authorized: Boolean(json.authorized),
        });
      })
      .catch(() => {
        if (cancelled) return;
        setState((prev) => ({ ...prev, loaded: true }));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (!state.loaded || !state.protected) return null;

  const unlock = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = token.trim();
    if (!trimmed) {
      setErr("请输入管理口令（EVOBIO_ADMIN_TOKEN 或 INGEST_TOKEN）。");
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      const res = await fetch("/api/site/evobio/write-session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: trimmed }),
      });
      const json = await readJsonSafe<{ ok?: boolean; code?: string }>(res);
      if (!res.ok || !json?.ok) {
        setErr(
          json?.code === "write_token_unconfigured"
            ? "后端未配置至少 16 位的 EVOBIO_ADMIN_TOKEN 或 INGEST_TOKEN。"
            : "口令不正确，请核对后重试。",
        );
        return;
      }
      setToken("");
      setState({ loaded: true, protected: true, authorized: true });
      if (onUnlocked) onUnlocked();
      else window.location.reload();
    } catch {
      setErr("网络异常，请稍后重试。");
    } finally {
      setBusy(false);
    }
  };

  const lock = async () => {
    setBusy(true);
    try {
      await fetch("/api/site/evobio/write-session", { method: "DELETE" });
      window.location.reload();
    } finally {
      setBusy(false);
    }
  };

  if (state.authorized) {
    return (
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/5 px-3 py-1.5 text-ui-caption text-ink-3">
        <span>已解锁私有访问保护（30 天 HttpOnly 会话有效）</span>
        <button
          type="button"
          disabled={busy}
          onClick={() => void lock()}
          className="rounded border border-line bg-surface px-2 py-0.5 text-ui-caption text-ink-2 hover:border-hot hover:text-hot disabled:opacity-50"
        >
          退出锁定
        </button>
      </div>
    );
  }

  return (
    <form
      onSubmit={(e) => void unlock(e)}
      className="card mb-4 space-y-2 border-amber-500/40 bg-amber-500/5 p-3.5 text-ui-caption-lg"
    >
      <div className="font-semibold text-ink">当前已启用私有访问保护（EVOBIO_WRITE_PROTECT）</div>
      <p className="text-ui-caption text-ink-3">
        输入 <code className="mono">EVOBIO_ADMIN_TOKEN</code>（未单独设置时填 <code className="mono">INGEST_TOKEN</code>）即可在当前浏览器解锁 30 天读写会话。
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <input
          type="password"
          value={token}
          onChange={(e) => setToken(e.target.value)}
          placeholder="输入管理访问口令…"
          className="min-w-[220px] flex-1 rounded-md border border-line bg-surface px-2.5 py-1.5 text-ui-caption text-ink focus:border-accent focus:outline-none"
          autoComplete="current-password"
        />
        <button
          type="submit"
          disabled={busy}
          className="rounded-md bg-accent px-3 py-1.5 text-ui-caption font-medium text-white hover:opacity-90 disabled:opacity-50"
        >
          {busy ? "校验中…" : "解锁会话"}
        </button>
      </div>
      {err && <div className="text-ui-caption text-hot">{err}</div>}
    </form>
  );
}
