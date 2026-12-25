"use client";
import { motion } from "framer-motion";
import type { ReactNode } from "react";
import { useMotion } from "@/components/motion";
export default function Template({ children }: { children: ReactNode }) {
  const { reduced, amp, dur } = useMotion();
  return (
    <motion.div initial={{ opacity: 0, y: reduced ? 0 : 8 * amp }} animate={{ opacity: 1, y: 0 }}
      transition={{ duration: dur(0.24), ease: "easeOut" }}>
      {children}
    </motion.div>
  );
}
