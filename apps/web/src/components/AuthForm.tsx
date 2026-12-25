"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { errMsg, post } from "@/lib/api";
import { useAuth } from "@/lib/auth-store";
import type { AuthResponse } from "@/lib/types";
import { Badge, Btn, Field, inputCls } from "./ui";

export default function AuthForm({ mode }: { mode: "login" | "register" }) {
  const router = useRouter();
  const setAuth = useAuth((s) => s.set);
  const [email, setEmail] = useState(mode === "login" ? "demo@fieldpulse.dev" : "");
  const [password, setPassword] = useState("");
  const [orgName, setOrgName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [mfaToken, setMfaToken] = useState<string | null>(null);
  const [mfaCode, setMfaCode] = useState("");
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setError(null);
    try {
      const res = mfaToken
        ? await post<AuthResponse>("/auth/mfa/challenge", { mfa_token: mfaToken, code: mfaCode })
        : mode === "login"
          ? await post<AuthResponse>("/auth/login", { email, password })
          : await post<AuthResponse>("/auth/register", { email, password, org_name: orgName });
      if (res.mfa_required && res.mfa_token) { setMfaToken(res.mfa_token); setBusy(false); return; }
      setAuth(res.user, res.org, res.role);
      router.replace("/app");
    } catch (err) { setError(errMsg(err)); setBusy(false); }
  };
  return <main className="mesh grid min-h-screen place-items-center px-4 py-10">
    <div className="w-full max-w-md">
      <div className="mb-6 text-center">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/icon.svg" alt="" className="mx-auto h-11 w-11 rounded-xl" />
        <h1 className="mt-3 text-xl font-semibold text-ink">FieldPulse FDE</h1>
        <p className="mt-1 text-sm text-muted">Client environment operations for forward deployed engineers.</p>
      </div>
      <section className="rounded-2xl border border-line bg-white p-6 shadow-[0_8px_30px_rgba(15,23,42,.06)]">
        <h2 className="text-base font-semibold text-ink">{mode === "login" ? "Sign in" : "Create your workspace"}</h2>
        <form onSubmit={submit} className="mt-4 space-y-3">
          {mode === "register" && <Field label="Organization name">
            <input className={inputCls} value={orgName} onChange={(e) => setOrgName(e.target.value)} required placeholder="Acme field engineering" autoComplete="organization" /></Field>}
          <Field label="Work email">
            <input className={inputCls} type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" /></Field>
          <Field label="Password">
            <input className={inputCls} type="password" value={password} onChange={(e) => setPassword(e.target.value)} required
              autoComplete={mode === "login" ? "current-password" : "new-password"} minLength={mode === "register" ? 10 : undefined} /></Field>
          {mfaToken && <Field label="Authenticator or recovery code">
            <input className={inputCls} value={mfaCode} onChange={(e) => setMfaCode(e.target.value)}
              required autoComplete="one-time-code" inputMode="numeric" placeholder="123456" autoFocus /></Field>}
          {error && <p role="alert" className="rounded-lg bg-rose/5 px-3 py-2 text-[13px] text-rose">{error}</p>}
          <Btn type="submit" disabled={busy} className="w-full py-2">{busy ? "Working…" : mfaToken ? "Verify code" : mode === "login" ? "Sign in" : "Create workspace"}</Btn>
        </form>
        {mode === "login" && <div className="mt-4 rounded-xl border border-line bg-canvas px-4 py-3">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-semibold text-ink">Demo workspace</p><Badge value="sandbox" label="Sandbox Tenant" />
          </div>
          <p className="mono mt-1.5 text-xs text-muted">demo@fieldpulse.dev / fieldpulse-demo</p>
          <button className="mt-2 text-xs font-medium text-cobalt hover:underline"
            onClick={() => { setEmail("demo@fieldpulse.dev"); setPassword("fieldpulse-demo"); }}>Fill demo credentials</button>
        </div>}
        <p className="mt-4 text-center text-[13px] text-muted">
          {mode === "login" ? <>New to FieldPulse? <Link className="font-medium text-cobalt hover:underline" href="/register">Create a workspace</Link></>
            : <>Already have a workspace? <Link className="font-medium text-cobalt hover:underline" href="/login">Sign in</Link></>}
        </p>
      </section>
      <p className="mt-4 text-center text-[11px] text-muted">Sandbox data is seeded sample data and is labeled as such throughout the console.</p>
    </div>
  </main>;
}
