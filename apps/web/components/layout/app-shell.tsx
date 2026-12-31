"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import {
  Activity,
  ChevronsUpDown,
  Clock,
  FileClock,
  KeyRound,
  LayoutDashboard,
  LogOut,
  MonitorSmartphone,
  Printer,
  Receipt,
  Search,
  Server,
  Settings2,
  ScrollText,
  ShieldCheck,
  UserCog,
  Users,
  UsersRound,
} from "lucide-react";

import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Separator } from "@/components/ui/separator";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarTrigger,
} from "@/components/ui/sidebar";
import { Spinner } from "@/components/ui/spinner";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { formatDate, formatTime, roleLabel } from "@/lib/format";
import type { SessionUser } from "@/lib/types";
import { initials } from "@/lib/utils";

interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
  match?: string;
}

const MAIN_NAV: NavItem[] = [
  { href: "/dashboard", label: "运营概览", icon: LayoutDashboard },
  { href: "/sessions", label: "会话管理", icon: MonitorSmartphone },
  { href: "/events", label: "事件检索", icon: Search },
];

const AUTH_NAV: NavItem[] = [
  { href: "/admin/radius-users", label: "用户管理", icon: UsersRound },
  { href: "/admin/radius-groups", label: "用户组", icon: Users },
  { href: "/admin/radius-nas", label: "NAS 客户端", icon: Server },
  { href: "/admin/radius-auth-log", label: "认证日志", icon: FileClock },
  {
    href: "/sessions?state=history",
    label: "计费记录",
    icon: Receipt,
    match: "/sessions",
  },
];

const ADMIN_NAV: NavItem[] = [
  { href: "/admin/settings", label: "系统设置", icon: Settings2 },
  { href: "/admin/users", label: "管理员账号", icon: UserCog },
  { href: "/admin/assets", label: "资产设备", icon: Printer },
  { href: "/admin/audit-log", label: "审计日志", icon: ScrollText },
  { href: "/admin/health", label: "系统健康", icon: Activity },
];

function pageMeta(pathname: string): { section: string; title: string } {
  if (pathname.startsWith("/accounts/")) {
    return { section: "审计工作台", title: "账号详情" };
  }
  if (pathname.startsWith("/admin/radius-users")) {
    return { section: "认证管理", title: "用户管理" };
  }
  if (pathname.startsWith("/admin/radius-groups")) {
    return { section: "认证管理", title: "用户组" };
  }
  if (pathname.startsWith("/admin/radius-nas")) {
    return { section: "认证管理", title: "NAS 客户端" };
  }
  if (pathname.startsWith("/admin/radius-auth-log")) {
    return { section: "认证管理", title: "认证日志" };
  }
  if (pathname.startsWith("/admin/settings")) {
    return { section: "系统管理", title: "系统设置" };
  }
  if (pathname.startsWith("/admin/users")) {
    return { section: "系统管理", title: "管理员账号" };
  }
  if (pathname.startsWith("/admin/assets")) {
    return { section: "系统管理", title: "资产设备" };
  }
  if (pathname.startsWith("/admin/audit-log")) {
    return { section: "系统管理", title: "审计日志" };
  }
  if (pathname.startsWith("/admin/health")) {
    return { section: "系统管理", title: "系统健康" };
  }
  if (pathname.startsWith("/account/security")) {
    return { section: "审计工作台", title: "安全设置" };
  }
  if (pathname.startsWith("/sessions")) {
    return { section: "审计工作台", title: "会话管理" };
  }
  if (pathname.startsWith("/events")) {
    return { section: "审计工作台", title: "事件检索" };
  }
  return { section: "审计工作台", title: "运营概览" };
}

function isActive(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}

function NavGroup({
  title,
  items,
  pathname,
}: {
  title: string;
  items: NavItem[];
  pathname: string;
}) {
  return (
    <SidebarGroup>
      <SidebarGroupLabel>{title}</SidebarGroupLabel>
      <SidebarGroupContent>
        <SidebarMenu>
          {items.map((item) => {
            const active = isActive(pathname, item.match ?? item.href);
            const Icon = item.icon;
            return (
              <SidebarMenuItem key={item.href}>
                <SidebarMenuButton
                  asChild
                  isActive={active}
                  tooltip={item.label}
                >
                  <Link href={item.href}>
                    <Icon />
                    <span>{item.label}</span>
                  </Link>
                </SidebarMenuButton>
              </SidebarMenuItem>
            );
          })}
        </SidebarMenu>
      </SidebarGroupContent>
    </SidebarGroup>
  );
}

function Brand() {
  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <SidebarMenuButton size="lg" asChild>
          <Link href="/dashboard">
            <div className="grid flex-1 text-left text-sm leading-tight">
              <span className="truncate font-semibold">认证审计</span>
              <span className="truncate text-xs text-sidebar-foreground/70">
                办公网审计平台
              </span>
            </div>
          </Link>
        </SidebarMenuButton>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}

function SidebarUser({
  user,
  onLogout,
  onChangePassword,
  onSecuritySettings,
  loggingOut,
}: {
  user: SessionUser;
  onLogout: () => void;
  onChangePassword: () => void;
  onSecuritySettings: () => void;
  loggingOut: boolean;
}) {
  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <SidebarMenuButton
              size="lg"
              className="data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground"
            >
              <Avatar className="size-8 rounded-lg">
                <AvatarFallback className="rounded-lg bg-sidebar-primary text-sidebar-primary-foreground">
                  {initials(user.username)}
                </AvatarFallback>
              </Avatar>
              <div className="grid flex-1 text-left text-sm leading-tight">
                <span className="truncate font-semibold">{user.username}</span>
                <span className="truncate text-xs text-sidebar-foreground/70">
                  {roleLabel(user.role)}
                </span>
              </div>
              <ChevronsUpDown className="ml-auto" />
            </SidebarMenuButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            side="top"
            align="start"
            sideOffset={8}
            className="w-56"
          >
            <DropdownMenuLabel className="font-normal">
              <div className="flex flex-col gap-1">
                <p className="truncate text-sm font-medium">{user.username}</p>
                <Badge
                  variant={user.role === "admin" ? "info" : "secondary"}
                  className="w-fit"
                >
                  {roleLabel(user.role)}
                </Badge>
              </div>
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuItem onSelect={() => onSecuritySettings()}>
                <ShieldCheck data-icon />
                安全设置
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => onChangePassword()}>
                <KeyRound data-icon />
                修改密码
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={() => void onLogout()}
                disabled={loggingOut}
                className="text-destructive focus:text-destructive"
              >
                {loggingOut ? <Spinner data-icon /> : <LogOut data-icon />}
                退出登录
              </DropdownMenuItem>
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}

export function AppShell({
  user,
  children,
}: {
  user: SessionUser;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const [loggingOut, setLoggingOut] = useState(false);
  const [now, setNow] = useState<Date | null>(null);
  const meta = pageMeta(pathname);
  const sectionHref =
    meta.section === "系统管理"
      ? "/admin/settings"
      : meta.section === "认证管理"
        ? "/admin/radius-users"
        : "/dashboard";

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 30_000);
    setNow(new Date());
    return () => window.clearInterval(timer);
  }, []);

  async function handleLogout() {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      await fetch("/api/auth/logout", { method: "POST" });
    } catch {
      // Clear the local session view regardless of network state.
    }
    router.replace("/login");
    router.refresh();
  }

  return (
    <TooltipProvider delayDuration={0}>
      <SidebarProvider>
        <Sidebar collapsible="icon">
          <SidebarHeader>
            <Brand />
          </SidebarHeader>
          <SidebarContent>
            <NavGroup
              title="审计工作台"
              items={MAIN_NAV}
              pathname={pathname}
            />
            {user.role === "admin" ? (
              <>
                <NavGroup
                  title="认证管理"
                  items={AUTH_NAV}
                  pathname={pathname}
                />
                <NavGroup
                  title="系统管理"
                  items={ADMIN_NAV}
                  pathname={pathname}
                />
              </>
            ) : null}
          </SidebarContent>
          <SidebarFooter>
            <SidebarUser
              user={user}
              onLogout={() => void handleLogout()}
              onChangePassword={() => router.push("/change-password")}
              onSecuritySettings={() => router.push("/account/security")}
              loggingOut={loggingOut}
            />
          </SidebarFooter>
        </Sidebar>

        <SidebarInset>
          <header className="flex h-16 shrink-0 items-center gap-2 bg-background/80 px-4 backdrop-blur-md md:px-6">
            <SidebarTrigger className="-ml-1" />
            <Separator orientation="vertical" className="mr-2 h-4" />
            <Breadcrumb>
              <BreadcrumbList>
                <BreadcrumbItem className="hidden md:block">
                  <BreadcrumbLink asChild>
                    <Link href={sectionHref}>{meta.section}</Link>
                  </BreadcrumbLink>
                </BreadcrumbItem>
                <BreadcrumbSeparator className="hidden md:block" />
                <BreadcrumbItem>
                  <BreadcrumbPage>{meta.title}</BreadcrumbPage>
                </BreadcrumbItem>
              </BreadcrumbList>
            </Breadcrumb>
            <div className="ml-auto flex items-center gap-2">
              <Tooltip>
                <TooltipTrigger asChild>
                  <span
                    tabIndex={0}
                    className="hidden items-center gap-1.5 rounded-md px-2 py-1.5 text-xs text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring md:flex"
                  >
                    <Clock className="size-3.5" />
                    <span className="tabular-nums">
                      {now
                        ? `${formatDate(now.toISOString())} ${formatTime(
                            now.toISOString(),
                          )}`
                        : "—"}
                    </span>
                  </span>
                </TooltipTrigger>
                <TooltipContent>当前时间（北京时间）</TooltipContent>
              </Tooltip>
            </div>
          </header>
          <Separator />

          <main className="mx-auto w-full max-w-[1600px] flex-1 p-4 md:p-6 lg:p-8">
            {children}
          </main>
        </SidebarInset>
      </SidebarProvider>
    </TooltipProvider>
  );
}
