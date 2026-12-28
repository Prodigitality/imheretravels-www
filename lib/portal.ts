/**
 * The customer portal is a separate app, served at /account through a rewrite
 * (next.config.ts). PORTAL_ORIGIN is that app's own address, e.g.
 * https://imheretravels-portal.vercel.app. Unset = no portal: no rewrite and
 * no "Sign in" links. Read at build time, so changing it needs a redeploy.
 */
export function portalOrigin(raw = process.env.PORTAL_ORIGIN): string | null {
  const value = raw?.trim();
  if (!value) return null;
  const url = URL.canParse(value) ? new URL(value) : null;
  const local = url?.hostname === "localhost";
  if (!url || (url.protocol !== "https:" && !local) || url.origin !== value.replace(/\/$/, "")) {
    throw new Error("PORTAL_ORIGIN must be an address with no path, e.g. https://portal.example.com");
  }
  return url.origin;
}

/**
 * Where "Sign in" goes, or null while there is no portal. Signed-in customers
 * land on their overview, everyone else on the sign-in page. Link to it with a
 * plain <a>: it leaves this app, so next/link can't prefetch or open it.
 */
export const signInHref = (): string | null => (portalOrigin() ? "/account" : null);
