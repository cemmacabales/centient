"use client";

// #257: a campaign's versioned exports (v2). Each version is stored as
// generated, so its row count and SHA-256 describe exactly the file that
// downloads.
import { useEffect, useState } from "react";

interface ExportVersion {
  id: string;
  version: number;
  rowCount: number;
  paidRowCount: number;
  jsonlSha256: string;
  merkleRoot: string | null;
  anchorTxHash: string | null;
  anchorTxUrl: string | null;
  createdAt: string;
}

export default function ExportVersions({ campaignId }: { campaignId: string }) {
  const [versions, setVersions] = useState<ExportVersion[] | null>(null);
  const [anchorable, setAnchorable] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const base = `/api/admin/campaigns/${campaignId}/exports`;

  const [reload, setReload] = useState(0);

  useEffect(() => {
    let live = true;
    fetch(base, { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(String(res.status)))))
      .then((body: { exports: ExportVersion[]; anchorable: boolean }) => {
        if (!live) return;
        setVersions(body.exports);
        setAnchorable(body.anchorable);
      })
      .catch(() => {
        if (live) setError("Couldn't load the export versions.");
      });
    return () => {
      live = false;
    };
  }, [base, reload]);

  async function createVersion() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(base, { method: "POST" });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(body.message ?? "Couldn't create the export.");
        return;
      }
      if (body.anchorError) setError(`Created, but not anchored yet: ${body.anchorError}`);
      setReload((n) => n + 1);
    } finally {
      setBusy(false);
    }
  }

  async function anchor(exportId: string) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`${base}/${exportId}/anchor`, { method: "POST" });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        setError(body.message ?? "Couldn't anchor the export.");
      }
      setReload((n) => n + 1);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-6 border-t border-outline-variant/40 pt-5">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h3 className="font-label text-sm font-bold text-on-surface">Versioned exports</h3>
          <p className="mt-0.5 font-body text-xs text-on-surface-variant">
            JSONL and CSV with fixed splits and payout tx links. A version never changes.
          </p>
        </div>
        <button
          onClick={createVersion}
          disabled={busy}
          className="shrink-0 rounded-full border border-primary px-4 py-2 font-label text-xs font-semibold text-primary transition-colors hover:bg-primary-container/30 disabled:opacity-50"
        >
          {busy ? "Creating…" : "New version"}
        </button>
      </div>

      {error && <p className="mt-3 font-body text-xs text-error">{error}</p>}

      {versions && versions.length === 0 && (
        <p className="mt-3 font-body text-xs text-on-surface-variant">No versions yet.</p>
      )}

      {versions && versions.length > 0 && (
        <ul className="mt-3 max-h-48 space-y-2 overflow-y-auto">
          {versions.map((v) => (
            <li key={v.id} className="rounded-2xl bg-surface-container-low/60 px-4 py-3">
              <div className="flex items-center justify-between gap-3">
                <span className="font-label text-sm font-bold text-on-surface">v{v.version}</span>
                <span className="flex gap-3 font-label text-xs font-semibold">
                  <a className="text-primary hover:underline" href={`${base}/${v.id}?format=jsonl`}>
                    JSONL
                  </a>
                  <a className="text-primary hover:underline" href={`${base}/${v.id}?format=csv`}>
                    CSV
                  </a>
                </span>
              </div>
              <div className="mt-1 font-body text-xs text-on-surface-variant">
                {v.rowCount} rows · {v.paidRowCount} paid · {new Date(v.createdAt).toLocaleString()}
              </div>
              <div className="mt-1 truncate font-mono text-[11px] text-outline" title={v.jsonlSha256}>
                sha256 {v.jsonlSha256}
              </div>
              {v.merkleRoot && (
                <div className="mt-1 truncate font-mono text-[11px] text-outline" title={v.merkleRoot}>
                  root {v.merkleRoot}
                </div>
              )}
              {anchorable && v.merkleRoot && (
                <div className="mt-1.5 font-label text-xs font-semibold">
                  {v.anchorTxUrl ? (
                    <a className="text-primary hover:underline" href={v.anchorTxUrl} target="_blank" rel="noreferrer">
                      Anchored on-chain ↗
                    </a>
                  ) : (
                    <button onClick={() => anchor(v.id)} disabled={busy} className="text-primary hover:underline disabled:opacity-50">
                      Not anchored. Anchor now
                    </button>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
