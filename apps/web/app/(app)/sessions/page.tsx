import { Suspense } from "react";

import { SessionsView } from "@/components/sessions/sessions-view";
import { PageLoading } from "@/components/states";

export const metadata = {
  title: "会话管理",
};

export default function SessionsPage() {
  return (
    <Suspense fallback={<PageLoading />}>
      <SessionsView />
    </Suspense>
  );
}
