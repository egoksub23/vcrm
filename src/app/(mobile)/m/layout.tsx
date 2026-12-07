import type { Metadata } from "next";
import { MobileShell } from "@/components/mobile/mobile-shell";

export const metadata: Metadata = {
  robots: { index: false, follow: false, nocache: true },
};

export default function MobileLayout({ children }: { children: React.ReactNode }) {
  return <MobileShell>{children}</MobileShell>;
}
