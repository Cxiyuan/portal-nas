import { redirect } from "next/navigation";

import { getSession } from "@/lib/server/auth";
import { LoginForm } from "@/components/login/login-form";

export const metadata = {
  title: "登录",
};

export default async function LoginPage() {
  const session = await getSession();
  if (session) {
    redirect(session.mustChangePassword ? "/change-password" : "/dashboard");
  }

  return <LoginForm />;
}
