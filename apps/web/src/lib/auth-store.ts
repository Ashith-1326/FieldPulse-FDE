import { create } from "zustand";
import type { Org, Role, User } from "./types";
interface AuthState {
  user: User | null; org: Org | null; role: Role | null; ready: boolean;
  set: (user: User, org: Org, role?: Role | null) => void;
  setReady: () => void; clear: () => void;
}
export const useAuth = create<AuthState>((set) => ({
  user: null, org: null, role: null, ready: false,
  set: (user, org, role) => set({ user, org, role: role ?? null, ready: true }),
  setReady: () => set({ ready: true }),
  clear: () => set({ user: null, org: null, role: null, ready: true }),
}));
export const canWrite = (r: Role | null) => r === "owner" || r === "fde" || r === "client_admin";
export const canApprove = (r: Role | null) => r === "owner" || r === "fde";
