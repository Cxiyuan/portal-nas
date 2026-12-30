import { AccountView } from "@/components/accounts/account-view";
import { getSession } from "@/lib/server/auth";
import { decodeRouteParam } from "@/lib/utils";

export const metadata = {
  title: "账号详情",
};

export default async function AccountPage({
  params,
}: {
  params: Promise<{ account: string }>;
}) {
  const { account } = await params;
  const session = await getSession();
  // The app layout already redirects unauthenticated sessions; falling back
  // to auditor keeps this page read-only if the cookie disappears mid-render.
  return (
    <AccountView
      account={decodeRouteParam(account)}
      role={session?.role ?? "auditor"}
    />
  );
}
