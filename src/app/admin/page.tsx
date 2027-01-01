"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import "./admin.css";

/**
 * Media admin.
 *
 * Uploads go to /api/upload (a Pages Function backed by the MEDIA KV
 * namespace) and come back as /api/file/<key> URLs that can be used anywhere on
 * the site. The admin key is exchanged at /api/admin/login for a short-lived,
 * HttpOnly, SameSite=Strict session cookie; it is not stored by this page.
 */

type MediaFile = {
  key: string;
  name: string;
  type: string;
  size: number;
  uploaded: string | null;
  url: string;
};

function humanSize(bytes: number) {
  if (!bytes) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / Math.pow(1024, i)).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

function extensionOf(name: string) {
  const m = /\.([a-z0-9]+)$/i.exec(name);
  return m ? m[1].toUpperCase() : "FILE";
}

export default function AdminPage() {
  const [token, setToken] = useState("");
  const [authenticated, setAuthenticated] = useState(false);
  const [sessionExpires, setSessionExpires] = useState("");
  const [files, setFiles] = useState<MediaFile[]>([]);
  const [status, setStatus] = useState("");
  const [isError, setIsError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);
  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement | null>(null);

  const say = useCallback((message: string, error = false) => {
    setStatus(message);
    setIsError(error);
  }, []);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch("/api/list", { credentials: "same-origin" });
      if (res.status === 401) {
        setAuthenticated(false);
        setSessionExpires("");
        say("session expired — sign in again", true);
        return;
      }
      const data = await res.json();
      if (!res.ok) {
        say(data.error || `could not list (${res.status})`, true);
        return;
      }
      setFiles(data.files || []);
      say(`${data.count} file${data.count === 1 ? "" : "s"} stored`);
    } catch {
      say("could not reach the API — is this running on Cloudflare Pages?", true);
    }
  }, [say]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/admin/session", { credentials: "same-origin" });
        if (!res.ok) return;
        const data = await res.json();
        if (cancelled || !data.authenticated) return;
        setAuthenticated(true);
        setSessionExpires(data.expires_at || "");
        await refresh();
      } catch {
        /* stay signed out */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [refresh]);

  const login = useCallback(async () => {
    if (!token) {
      say("enter your admin key first", true);
      return;
    }
    try {
      const res = await fetch("/api/admin/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ token }),
      });
      const data = await res.json();
      if (!res.ok) {
        say(data.error || `sign in failed (${res.status})`, true);
        return;
      }
      setToken("");
      setAuthenticated(true);
      setSessionExpires(data.expires_at || "");
      say("signed in — the session cookie is HttpOnly and expires in one hour");
      await refresh();
    } catch {
      say("could not reach the API — is this running on Cloudflare Pages?", true);
    }
  }, [token, say, refresh]);

  const logout = useCallback(async () => {
    try {
      await fetch("/api/admin/logout", {
        method: "POST",
        credentials: "same-origin",
      });
    } catch {
      /* the browser clears the cookie on the response when reachable */
    }
    setAuthenticated(false);
    setSessionExpires("");
    setFiles([]);
    setToken("");
    say("signed out");
  }, [say]);

  const upload = useCallback(
    async (list: FileList | File[] | null) => {
      const chosen = list ? Array.from(list) : [];
      if (!chosen.length) return;
      if (!authenticated) {
        say("sign in first", true);
        return;
      }
      setBusy(true);
      const failures: string[] = [];
      const created: MediaFile[] = [];

      for (const file of chosen) {
        say(`uploading ${file.name} …`);
        const body = new FormData();
        body.append("file", file);
        try {
          const res = await fetch("/api/upload", {
            method: "POST",
            credentials: "same-origin",
            body,
          });
          const data = await res.json();
          if (res.status === 401) {
            setAuthenticated(false);
            setSessionExpires("");
            failures.push(`${file.name}: session expired`);
            break;
          }
          if (res.ok) {
            created.push({
              key: data.key,
              name: data.name,
              type: data.type,
              size: data.size,
              uploaded: new Date().toISOString(),
              url: data.url,
            });
          } else {
            failures.push(`${file.name}: ${data.error || res.status}`);
          }
        } catch (err) {
          failures.push(`${file.name}: ${err instanceof Error ? err.message : "network error"}`);
        }
      }

      // Insert what was created instead of re-listing: a KV list is eventually
      // consistent, so re-listing right after an upload can return the old set
      // and make a successful upload look like it failed. Equally important, the
      // result message must not be overwritten by a refresh — that is what hid
      // the real error the first time this was tested against production.
      if (created.length) setFiles((current) => [...created, ...current]);
      setBusy(false);
      if (failures.length) {
        say(
          `uploaded ${created.length}, failed ${failures.length}\n${failures.join("\n")}`,
          true
        );
      } else {
        say(`uploaded ${created.length} file${created.length === 1 ? "" : "s"}`);
      }
    },
    [authenticated, say]
  );

  const remove = useCallback(
    async (file: MediaFile) => {
      if (!window.confirm(`Delete ${file.name}? This cannot be undone.`)) return;
      try {
        const res = await fetch("/api/delete", {
          method: "POST",
          headers: { "content-type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({ key: file.key }),
        });
        const data = await res.json();
        if (res.status === 401) {
          setAuthenticated(false);
          setSessionExpires("");
          say("session expired — sign in again", true);
          return;
        }
        if (!res.ok) {
          say(data.error || "delete failed", true);
          return;
        }
        // Drop it locally rather than re-listing: a KV list is eventually
        // consistent, so an immediate refresh can still show the file for up to
        // about a minute and look like the delete failed.
        setFiles((current) => current.filter((f) => f.key !== file.key));
        say(`deleted ${file.name}`);
      } catch {
        say("delete failed", true);
      }
    },
    [say]
  );

  const copy = useCallback(
    async (file: MediaFile) => {
      const url = `${window.location.origin}${file.url}`;
      try {
        await navigator.clipboard.writeText(url);
        say(`copied ${url}`);
      } catch {
        say(url);
      }
    },
    [say]
  );

  const shown = query
    ? files.filter((f) => f.name.toLowerCase().includes(query.toLowerCase()))
    : files;

  const totalBytes = files.reduce((sum, f) => sum + (f.size || 0), 0);

  return (
    <main className="adm">
      <div className="adm-wrap">
        <h1>Media admin</h1>
        <p className="sub">
          Upload images, documents and files. Each one lands at{" "}
          <code>/api/file/&lt;name&gt;</code> and can be linked from anywhere on the
          site. Storage: <code>{humanSize(totalBytes)}</code> in {files.length} file
          {files.length === 1 ? "" : "s"}.
        </p>

        <section className="adm-card">
          <div className="adm-row">
            <input
              type="password"
              value={token}
              placeholder="admin key"
              aria-label="admin key"
              autoComplete="off"
              onChange={(e) => setToken(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") login();
              }}
            />
            <button type="button" className="primary" onClick={login} disabled={busy}>
              Sign in
            </button>
            <button type="button" onClick={() => refresh()} disabled={busy || !authenticated}>
              Refresh
            </button>
            {authenticated && (
              <button type="button" onClick={logout} disabled={busy}>
                Sign out
              </button>
            )}
          </div>
          {authenticated ? (
            <p className="hint">
              Signed in. The session cookie is HttpOnly and SameSite=Strict; it expires
              {sessionExpires ? ` at ${new Date(sessionExpires).toLocaleString()}` : " in one hour"}.
            </p>
          ) : (
            <p className="hint">
              Enter the <b>ADMIN_TOKEN</b> value set on the Cloudflare Pages project.
              It is exchanged for a short-lived, HttpOnly session cookie; the key is not
              stored in this browser.
            </p>
          )}
        </section>

        <section
          className={`adm-card drop ${over ? "over" : ""}`}
          onClick={() => inputRef.current?.click()}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") inputRef.current?.click();
          }}
          role="button"
          tabIndex={0}
          onDragOver={(e) => {
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setOver(false);
            upload(e.dataTransfer.files);
          }}
        >
          <strong>{busy ? "Uploading…" : "Drop files here, or click to choose"}</strong>
          <span>Images, PDFs, certificates, archives — anything up to 24 MB each</span>
          <input
            ref={inputRef}
            type="file"
            multiple
            hidden
            onChange={(e) => {
              upload(e.target.files);
              e.target.value = "";
            }}
          />
        </section>

        <div className={`status ${isError ? "error" : ""}`} role="status" aria-live="polite">
          {status}
        </div>

        <section className="adm-card" style={{ marginTop: 18 }}>
          <div className="adm-row" style={{ marginBottom: 14 }}>
            <input
              type="search"
              value={query}
              placeholder="filter by name"
              aria-label="filter uploads"
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>

          {shown.length === 0 ? (
            <p className="empty">
              {files.length === 0
                ? "Nothing uploaded yet."
                : "No file matches that filter."}
            </p>
          ) : (
            <div className="grid">
              {shown.map((file) => (
                <div className="file" key={file.key}>
                  <div className="thumb">
                    {file.type.startsWith("image/") ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={file.url} alt={file.name} loading="lazy" />
                    ) : (
                      <span className="ext">{extensionOf(file.name)}</span>
                    )}
                  </div>
                  <div className="meta">
                    <div className="fname" title={file.name}>
                      {file.name}
                    </div>
                    <div className="fsize">{humanSize(file.size)}</div>
                    <div className="actions">
                      <button type="button" onClick={() => copy(file)}>
                        Copy URL
                      </button>
                      <button
                        type="button"
                        className="danger"
                        onClick={() => remove(file)}
                      >
                        Delete
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </main>
  );
}
