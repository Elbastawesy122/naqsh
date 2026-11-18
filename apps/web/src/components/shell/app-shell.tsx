'use client';

// Application shell for every module (F4; §16.4, §17). Sidebar at the inline start (right in
// Arabic), a sheet for small screens, the user menu, and the session states of the UI guard.
// The guard is UX only: `/api/auth/me` decides who is signed in; the API enforces everything.
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useState, type ReactNode } from 'react';

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { AlertIcon, MenuIcon } from '@/components/ui/icons';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import { isApiError } from '@/lib/api';
import { isActive, visibleNavItems, type NavItem } from '@/lib/navigation';
import { useSession } from '@/lib/query/use-session';
import { cn } from '@/lib/utils';

import { NotificationBell } from '@/features/notifications/notification-bell';

import { UserMenu } from './user-menu';

function NavList({ items, onNavigate }: { items: readonly NavItem[]; onNavigate?: () => void }) {
  const pathname = usePathname();
  return (
    <ul className="grid gap-1">
      {items.map((item) => {
        const active = isActive(item, pathname);
        const classes =
          'flex items-center justify-between gap-2 rounded-md px-3 py-2 text-sm font-medium transition-colors';
        return (
          <li key={item.module} data-module={item.module}>
            {item.available ? (
              <Link
                href={item.href}
                aria-current={active ? 'page' : undefined}
                onClick={onNavigate}
                className={cn(
                  classes,
                  active
                    ? 'bg-primary text-primary-foreground'
                    : 'hover:bg-accent hover:text-accent-foreground',
                )}
              >
                {item.label}
              </Link>
            ) : (
              <span
                aria-disabled="true"
                className={cn(classes, 'cursor-not-allowed text-muted-foreground')}
              >
                {item.label}
                <span className="rounded bg-muted px-1.5 py-0.5 text-[0.7rem] font-normal">
                  قريبًا
                </span>
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function Brand() {
  return (
    <Link href="/" className="flex items-center gap-2 text-lg font-bold text-primary">
      <span className="grid size-8 place-items-center rounded-lg bg-primary text-base text-primary-foreground">
        ن
      </span>
      نقش
    </Link>
  );
}

function SessionNotice({ error }: { error: unknown }) {
  if (isApiError(error) && error.code === 'UNAUTHENTICATED') return null; // redirecting to login
  const message = isApiError(error) ? error.userMessage : 'حدث خطأ غير متوقع.';
  return (
    <Alert variant="warning" data-testid="session-unavailable">
      <AlertIcon />
      <AlertTitle>تعذّر التحقق من الجلسة</AlertTitle>
      <AlertDescription>{message}</AlertDescription>
    </Alert>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const session = useSession();
  const [menuOpen, setMenuOpen] = useState(false);
  const user = session.data?.user;
  const items = visibleNavItems(user?.roles ?? []);
  const navLabel = 'التنقل الرئيسي';

  return (
    <div className="flex min-h-dvh">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:start-2 focus:top-2 focus:z-50 focus:rounded focus:bg-background focus:px-3 focus:py-2"
      >
        تخطَّ إلى المحتوى
      </a>

      <aside
        data-testid="sidebar"
        className="sticky top-0 hidden h-dvh w-64 shrink-0 flex-col gap-6 border-e bg-sidebar p-4 text-sidebar-foreground md:flex"
      >
        <Brand />
        <nav aria-label={navLabel}>
          <NavList items={items} />
        </nav>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-3 border-b bg-background/95 px-4 backdrop-blur">
          <div className="flex min-w-0 items-center gap-2 md:hidden">
            <Sheet open={menuOpen} onOpenChange={setMenuOpen}>
              <Button
                variant="ghost"
                size="icon"
                aria-label="فتح القائمة"
                onClick={() => {
                  setMenuOpen(true);
                }}
              >
                <MenuIcon />
              </Button>
              <SheetContent side="start" data-testid="mobile-nav">
                <SheetHeader>
                  <SheetTitle>القائمة</SheetTitle>
                  <SheetDescription className="sr-only">روابط وحدات النظام</SheetDescription>
                </SheetHeader>
                <nav aria-label={navLabel} className="px-4">
                  <NavList
                    items={items}
                    onNavigate={() => {
                      setMenuOpen(false);
                    }}
                  />
                </nav>
              </SheetContent>
            </Sheet>
            <Brand />
          </div>
          <div className="hidden md:block" />
          {session.isPending ? (
            <Skeleton className="h-8 w-32" />
          ) : user !== undefined ? (
            <div className="flex min-w-0 items-center gap-1 sm:gap-2">
              <NotificationBell />
              <UserMenu fullName={user.fullName} email={user.email} roles={user.roles} />
            </div>
          ) : null}
        </header>

        <main id="main" className="flex-1 p-4 md:p-6">
          {/* One minmax(0,1fr) column: page content can never widen the page beyond the screen. */}
          <div className="mx-auto grid w-full max-w-6xl grid-cols-1 gap-6">
            {session.isError && <SessionNotice error={session.error} />}
            {children}
          </div>
        </main>
      </div>
    </div>
  );
}
