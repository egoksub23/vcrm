import type { DefaultSession } from "next-auth";

/** Summary of one workspace a user belongs to, embedded in the JWT. */
export interface AccountSummary {
  id: string;
  name: string;
  role: string;
}

declare module "next-auth" {
  interface Session {
    user: {
      id: string;
      /** The workspace the user is currently operating in.
       *  Null only when a multi-account user has not yet chosen one. */
      active_account_id: string | null;
      /** Set when the user has memberships in more than one workspace. */
      accounts?: AccountSummary[];
      /** True when the user has passed the password step but MFA is still required. */
      mfaPending?: boolean;
    } & DefaultSession["user"];
  }
}

declare module "next-auth/jwt" {
  interface JWT {
    active_account_id?: string | null;
    accounts?: AccountSummary[];
    /** MFA state: true = password verified, MFA not yet complete. */
    mfaPending?: boolean;
  }
}
