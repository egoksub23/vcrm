import { createAdminPgDb } from "@/lib/postgres/db";

/**
 * Give a login that has no profile its own workspace and profile (migration 264). Does nothing when it has one.
 * Throws when the profile cannot be read or created: the caller must not carry on without it.
 */
export async function ensureProfile(userId: string, name?: string | null): Promise<void> {
  const admin = createAdminPgDb();
  const { data, error } = await admin
    .from("profiles")
    .select("user_id")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw new Error(`could not read the profile: ${error.message}`);
  if (data) return;

  const { error: repairError } = await admin.rpc("bootstrap_user_profile", {
    p_user_id: userId,
    p_display_name: name ?? null,
  });
  if (repairError) throw new Error(`could not create the profile: ${repairError.message}`);
}
