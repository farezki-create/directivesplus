const WINDOW_MINUTES = 15;
const MAX_FAILURES = 5;

/** Adresse du client telle que vue par la passerelle Supabase. */
export function getClientIp(req: Request): string {
  const forwarded = req.headers.get("x-forwarded-for") || "";
  const candidate = forwarded.split(",")[0].trim();
  // Colonne de type inet : n'accepter qu'une adresse plausible.
  return /^[0-9a-fA-F:.]{3,45}$/.test(candidate) ? candidate : "0.0.0.0";
}

/**
 * True si l'adresse a dépassé le nombre d'échecs autorisés.
 * En cas d'erreur de lecture, on refuse (fail closed).
 */
export async function isRateLimited(supabase: any, ip: string): Promise<boolean> {
  const since = new Date(Date.now() - WINDOW_MINUTES * 60 * 1000).toISOString();
  const { count, error } = await supabase
    .from("access_code_attempts")
    .select("id", { count: "exact", head: true })
    .eq("ip_address", ip)
    .eq("success", false)
    .gte("attempt_time", since);

  if (error) {
    console.error("Rate limit check failed:", error.message);
    return true;
  }
  return (count ?? 0) >= MAX_FAILURES;
}

/** Enregistre une tentative. Le code d'accès n'est jamais conservé. */
export async function recordAttempt(
  supabase: any,
  ip: string,
  success: boolean,
  userAgent: string | null
): Promise<void> {
  const { error } = await supabase.from("access_code_attempts").insert({
    ip_address: ip,
    success,
    user_agent: userAgent ? userAgent.slice(0, 255) : null,
  });
  if (error) {
    console.error("Failed to record access attempt:", error.message);
  }
}
