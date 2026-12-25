import type { Metadata } from "next";
import { Inter, JetBrains_Mono } from "next/font/google";
import type { ReactNode } from "react";
import Providers from "@/components/Providers";
import "./globals.css";
const inter = Inter({ subsets: ["latin"], variable: "--font-inter", weight: ["400", "500", "600"] });
const mono = JetBrains_Mono({ subsets: ["latin"], variable: "--font-jetbrains", weight: ["400", "500", "600"] });
export const metadata: Metadata = {
  title: "FieldPulse FDE — client environment operations",
  description: "Deploy, verify and audit releases across client environments with SLA and incident visibility.",
  icons: { icon: "/icon.svg" },
};
export default function RootLayout({ children }: { children: ReactNode }) {
  return <html lang="en"><body className={`${inter.variable} ${mono.variable}`}><Providers>{children}</Providers></body></html>;
}
