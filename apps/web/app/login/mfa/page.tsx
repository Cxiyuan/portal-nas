import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import { MfaForm } from "@/components/login/mfa-form";
import {
  MFA_CHALLENGE_COOKIE,
  verifyMfaChallengeToken,
} from "@/lib/jwt";
import { getSession } from "@/lib/server/auth";

export const metadata = {
  title: "两步验证",
};

export default async function LoginMfaPage() {
  const session = await getSession();
  if (session) {
    redirect(session.mustChangePassword ? "/change-password" : "/dashboard");
  }

  const store = await cookies();
  const token = store.get(MFA_CHALLENGE_COOKIE)?.value;
  const challenge = token ? await verifyMfaChallengeToken(token) : null;
  if (!challenge) {
    redirect("/login");
  }

  return <MfaForm username={challenge.username} />;
}
