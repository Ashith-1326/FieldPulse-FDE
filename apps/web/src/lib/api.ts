export const API_BASE = (process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000").replace(/\/$/, "");
const A = "fp_access_token", R = "fp_refresh_token";
export const tokens = {
  get: () => (typeof window === "undefined" ? null : localStorage.getItem(A)),
  refresh: () => (typeof window === "undefined" ? null : localStorage.getItem(R)),
  set: (a: string, r: string) => { localStorage.setItem(A, a); localStorage.setItem(R, r); },
  clear: () => { localStorage.removeItem(A); localStorage.removeItem(R); },
};
export class ApiError extends Error {
  status: number; code?: string;
  constructor(status: number, detail: string, code?: string) { super(detail); this.status = status; this.code = code; }
}
async function raw(path: string, init: RequestInit, auth: boolean): Promise<Response> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  const t = tokens.get();
  if (auth && t) headers.set("Authorization", `Bearer ${t}`);
  return fetch(`${API_BASE}/api/v1${path}`, { ...init, headers });
}
export async function api<T>(path: string, init: RequestInit = {}, auth = true): Promise<T> {
  let res: Response;
  try { res = await raw(path, init, auth); }
  catch { throw new ApiError(0, `Cannot reach the FieldPulse API at ${API_BASE}. Check that the API service is running.`); }
  if (res.status === 401 && auth && tokens.refresh() && !path.startsWith("/auth/")) {
    try {
      const rr = await raw("/auth/refresh", { method: "POST", body: JSON.stringify({ refresh_token: tokens.refresh() }) }, false);
      if (rr.ok) {
        const d = (await rr.json()) as { access_token: string; refresh_token: string };
        tokens.set(d.access_token, d.refresh_token);
        res = await raw(path, init, auth);
      }
    } catch { /* fall through to error below */ }
  }
  if (!res.ok) {
    let detail = `Request failed (${res.status})`, code: string | undefined;
    try { const d = await res.json(); if (typeof d?.detail === "string") detail = d.detail; code = d?.code; } catch { /* non-json */ }
    if (res.status === 401) tokens.clear();
    throw new ApiError(res.status, detail, code);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}
export const post = <T,>(path: string, body: unknown, auth = true) => api<T>(path, { method: "POST", body: JSON.stringify(body) }, auth);
export const put = <T,>(path: string, body: unknown) => api<T>(path, { method: "PUT", body: JSON.stringify(body) });
export const patch = <T,>(path: string, body: unknown) => api<T>(path, { method: "PATCH", body: JSON.stringify(body) });
export const del = <T,>(path: string) => api<T>(path, { method: "DELETE" });
export async function downloadBundle(id: string) {
  const res = await raw(`/bundles/${id}/download`, {}, true);
  if (!res.ok) throw new ApiError(res.status, `Bundle download failed (${res.status})`);
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a"); a.href = url; a.download = `fieldpulse-bundle-${id}.json`; a.click();
  URL.revokeObjectURL(url);
}
export const errMsg = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong. Try again.");
