// Same-origin API via Next.js rewrite proxy (/api/* -> API origin).
// Sessions are HttpOnly cookies set by the API; no token is ever stored in
// localStorage/sessionStorage or held in JS. credentials:"include" sends the
// cookies; X-FieldPulse-Client satisfies the API's CSRF custom-header check.
export class ApiError extends Error {
  status: number; code?: string;
  constructor(status: number, detail: string, code?: string) { super(detail); this.status = status; this.code = code; }
}
async function raw(path: string, init: RequestInit): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("X-FieldPulse-Client", "web");
  if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  return fetch(`/api/v1${path}`, { ...init, headers, credentials: "include" });
}
let refreshing: Promise<boolean> | null = null;
function refreshOnce(): Promise<boolean> {
  refreshing ??= raw("/auth/refresh", { method: "POST" })
    .then((r) => r.ok).catch(() => false)
    .finally(() => { refreshing = null; });
  return refreshing;
}
export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  let res: Response;
  try { res = await raw(path, init); }
  catch { throw new ApiError(0, "Cannot reach the FieldPulse API. Check that the API service is running."); }
  if (res.status === 401 && !path.startsWith("/auth/") && await refreshOnce()) {
    res = await raw(path, init); // retry once with rotated cookie session
  }
  if (!res.ok) {
    let detail = `Request failed (${res.status})`, code: string | undefined;
    try { const d = await res.json(); if (typeof d?.detail === "string") detail = d.detail; code = d?.code; } catch { /* non-json */ }
    throw new ApiError(res.status, detail, code);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}
export const post = <T,>(path: string, body?: unknown) =>
  api<T>(path, { method: "POST", body: body === undefined ? undefined : JSON.stringify(body) });
export const put = <T,>(path: string, body: unknown) => api<T>(path, { method: "PUT", body: JSON.stringify(body) });
export const patch = <T,>(path: string, body: unknown) => api<T>(path, { method: "PATCH", body: JSON.stringify(body) });
export const del = <T,>(path: string) => api<T>(path, { method: "DELETE" });
export async function logout() {
  try { await raw("/auth/logout", { method: "POST" }); } catch { /* cookie cleared server-side when reachable */ }
}
export async function downloadBundle(id: string) {
  const res = await raw(`/bundles/${id}/download`, {});
  if (!res.ok) throw new ApiError(res.status, `Bundle download failed (${res.status})`);
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a"); a.href = url; a.download = `fieldpulse-bundle-${id}.json`; a.click();
  URL.revokeObjectURL(url);
}
export const errMsg = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong. Try again.");
