"use client";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { tokens } from "@/lib/api";
export default function Home() {
  const router = useRouter();
  useEffect(() => { router.replace(tokens.get() ? "/app" : "/login"); }, [router]);
  return <main className="mesh grid min-h-screen place-items-center text-sm text-muted">Loading FieldPulse…</main>;
}
