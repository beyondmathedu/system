import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

/** Sliding session lifetime: refresh auth cookie expiry on each request (30 days). */
const REMEMBER_ME_MAX_AGE_SEC = 30 * 24 * 60 * 60;

export async function proxy(request: NextRequest) {
  let response = NextResponse.next({ request });

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!supabaseUrl || !supabaseAnonKey) return response;

  const supabase = createServerClient(supabaseUrl, supabaseAnonKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet) {
        cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
        response = NextResponse.next({ request });
        cookiesToSet.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
      },
    },
  });

  // Refresh session from cookies without a round-trip to Auth (getUser hits the server every time).
  // Server Components still call getUser() / profile where verification matters.
  const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
  // Stale cookies (e.g. project URL/key changed, JWT secret rotated, or revoked session) → clear so user can log in again.
  if (
    sessionError &&
    (sessionError.code === "refresh_token_not_found" ||
      /invalid refresh token|refresh token not found/i.test(sessionError.message ?? ""))
  ) {
    await supabase.auth.signOut();
    // Tell the login page why the user was signed out instead of dropping them silently.
    const loginUrl = request.nextUrl.clone();
    loginUrl.pathname = "/login";
    loginUrl.search = "?error=session_expired";
    return NextResponse.redirect(loginUrl);
  }
  if (sessionData?.session) {
    // Keep the auth cookies sliding: refresh their expiry on every request so an
    // active user stays signed in instead of being logged out mid-session.
    const maxAge = REMEMBER_ME_MAX_AGE_SEC;
    for (const cookie of request.cookies.getAll()) {
      if (!cookie.name.startsWith("sb-")) continue;
      response.cookies.set(cookie.name, cookie.value, {
        path: "/",
        sameSite: "lax",
        httpOnly: false,
        maxAge,
      });
    }
  }
  return response;
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|login|reset-password|auth/confirm|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
