import { redirect } from "next/navigation";

import { ChangePasswordForm } from "@/components/account/change-password-form";
import { getSession } from "@/lib/server/auth";

export const metadata = {
  title: "修改密码",
};

export default async function ChangePasswordPage() {
  const session = await getSession();
  if (!session) {
    redirect("/login");
  }

  return (
    <ChangePasswordForm
      username={session.username}
      required={session.mustChangePassword === true}
    />
  );
}
