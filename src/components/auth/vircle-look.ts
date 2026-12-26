import type { CSSProperties } from "react";
import { Poppins } from "next/font/google";

const poppins = Poppins({ subsets: ["latin"], weight: ["400", "500", "600", "700", "800"], display: "swap" });

/** The typeface vircle.com uses, for the public Halo pages. */
export const vircleFont = poppins.className;

/**
 * Vircle's own colours for the public pages (sign-in, privacy). They stay the same
 * whichever theme or dark mode this browser last used inside Halo.
 */
export const vircleColours = {
  colorScheme: "light",
  "--background": "#fafdff",
  "--foreground": "#122460",
  "--card": "#ffffff",
  "--card-foreground": "#122460",
  "--muted": "#f3f7fc",
  "--muted-foreground": "#56617a",
  "--accent": "#e8fffc",
  "--accent-foreground": "#122460",
  "--border": "#dbe4f0",
  "--input": "#dbe4f0",
  "--primary": "#006fd1",
  "--primary-foreground": "#ffffff",
  "--ring": "#006fd1",
} as CSSProperties;

/** The soft pink-to-mint wash behind vircle.com's pages. */
export const vircleWash = "bg-[linear-gradient(100deg,#ffe7f4_0%,#fafdff_48%,#e8fffc_100%)]";
