import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";

import "./globals.css";
import { Toaster } from "@/components/ui/sonner";

export const metadata: Metadata = {
  title: {
    default: "认证审计系统",
    template: "%s · 认证审计系统",
  },
  description: "办公网上网认证审计平台：会话、DNS、TLS、HTTP 与 QUIC 审计。",
  applicationName: "认证审计系统",
  icons: {
    icon: "/favicon.svg",
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#0b1220",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="zh-CN">
      <body className="min-h-svh bg-background font-sans text-foreground antialiased">
        {children}
        <Toaster theme="light" position="bottom-right" />
      </body>
    </html>
  );
}
