import { AccountView } from "@/components/accounts/account-view";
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
  return <AccountView account={decodeRouteParam(account)} />;
}
