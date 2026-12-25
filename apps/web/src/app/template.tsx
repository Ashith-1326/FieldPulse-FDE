"use client";
import { motion, useReducedMotion } from "framer-motion";
import type { ReactNode } from "react";
export default function Template({ children }: { children: ReactNode }) {
  const reduce = useReducedMotion();
  return <motion.div initial={{ opacity: 0, y: reduce ? 0 : 6 }} animate={{ opacity: 1, y: 0 }}
    transition={{ duration: reduce ? 0 : 0.22, ease: "easeOut" }}>{children}</motion.div>;
}
