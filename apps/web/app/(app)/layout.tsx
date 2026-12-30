import type { ReactNode } from "react";
import { redirect } from "next/navigation";

import { AppShell } from "@/components/layout/app-shell";
import { getSession } from "@/lib/server/auth";

export default async function AppLayout({
  children,
}: {
  children: ReactNode;
}) {
  const session = await getSession();
  if (!session) {
    redirect("/login");
  }
  if (session.mustChangePassword) {
    // Defence in depth: middleware also redirects, but a direct server render
    // must never expose the app shell before the default password is rotated.
    redirect("/change-password");
  }

  return <AppShell user={session}>{children}</AppShell>;
}
