const WINDOW_MINUTES = 15;
const MAX_FAILURES_PER_IP = 5;
const MAX_FAILURES_PER_IDENTITY = 10;

const isIp = (value: string) => /^[0-9a-fA-F:.]{3,45}$/.test(value);

/**
 * Adresse du client. Le premier élément de X-Forwarded-For est fourni par
 * l'appelant et ne doit pas servir de clé : on prend l'adresse posée par la
 * passerelle (cf-connecting-ip, x-real-ip), sinon le dernier saut ajouté.
 */
export function getClientIp(req: Request): string {
  const forwarded = (req.headers.get("x-forwarded-for") || "").split(",").map((v) => v.trim()).filter(Boolean);
  const candidates = [
    req.headers.get("cf-connecting-ip")?.trim(),
    req.headers.get("x-real-ip")?.trim(),
    forwarded[forwarded.length - 1],
  ];
  return candidates.find((v): v is string => !!v && isIp(v)) ?? "0.0.0.0";
}

/**
 * Clé de limitation par patient visé : empreinte de l'identité saisie.
 * Elle borne les essais de codes contre une même personne, quelle que soit
 * l'adresse de l'appelant. Ni l'identité ni le code ne sont conservés en clair.
 */
export async function identityKey(firstName: string, lastName: string, birthDate: string): Promise<string> {
  const norm = (v: string) => v.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
  const data = new TextEncoder().encode(`${norm(lastName)}|${norm(firstName)}|${birthDate}`);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  return "idh:" + Array.from(digest.slice(0, 16), (b) => b.toString(16).padStart(2, "0")).join("");
}

async function countFailures(supabase: any, column: string, value: string, since: string): Promise<number | null> {
  const { count, error } = await supabase
    .from("access_code_attempts")
    .select("id", { count: "exact", head: true })
    .eq(column, value)
    .eq("success", false)
    .gte("attempt_time", since);
  if (error) {
    console.error("Rate limit check failed:", error.message);
    return null;
  }
  return count ?? 0;
}

/**
 * True si l'adresse ou l'identité visée a dépassé le nombre d'échecs autorisés.
 * En cas d'erreur de lecture, on refuse (fail closed).
 */
export async function isRateLimited(supabase: any, ip: string, idKey: string): Promise<boolean> {
  const since = new Date(Date.now() - WINDOW_MINUTES * 60 * 1000).toISOString();
  const byIp = await countFailures(supabase, "ip_address", ip, since);
  if (byIp === null || byIp >= MAX_FAILURES_PER_IP) return true;
  // La colonne access_code reçoit l'empreinte d'identité, jamais le code saisi.
  const byIdentity = await countFailures(supabase, "access_code", idKey, since);
  return byIdentity === null || byIdentity >= MAX_FAILURES_PER_IDENTITY;
}

/** Enregistre une tentative. Le code d'accès n'est jamais conservé. */
export async function recordAttempt(
  supabase: any,
  ip: string,
  idKey: string,
  success: boolean,
  userAgent: string | null
): Promise<void> {
  const { error } = await supabase.from("access_code_attempts").insert({
    ip_address: ip,
    access_code: idKey,
    success,
    user_agent: userAgent ? userAgent.slice(0, 255) : null,
  });
  if (error) {
    console.error("Failed to record access attempt:", error.message);
  }
}
