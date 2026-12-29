import { Suspense } from "react";

import { EventsView } from "@/components/events/events-view";
import { PageLoading } from "@/components/states";

export const metadata = {
  title: "事件检索",
};

export default function EventsPage() {
  return (
    <Suspense fallback={<PageLoading />}>
      <EventsView />
    </Suspense>
  );
}
