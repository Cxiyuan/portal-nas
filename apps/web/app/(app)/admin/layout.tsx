import type { ReactNode } from "react";
import { redirect } from "next/navigation";

import { getSession } from "@/lib/server/auth";

export default async function AdminLayout({
  children,
}: {
  children: ReactNode;
}) {
  const session = await getSession();
  if (!session) {
    redirect("/login");
  }
  if (session.mustChangePassword) {
    redirect("/change-password");
  }
  if (session.role !== "admin") {
    redirect("/dashboard");
  }

  return <>{children}</>;
}
