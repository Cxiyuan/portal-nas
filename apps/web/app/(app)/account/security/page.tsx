import { redirect } from "next/navigation";

import { MfaSettings } from "@/components/account/mfa-settings";
import { getSession } from "@/lib/server/auth";

export const metadata = {
  title: "安全设置",
};

export default async function AccountSecurityPage() {
  const session = await getSession();
  if (!session) {
    redirect("/login");
  }

  return <MfaSettings username={session.username} />;
}
