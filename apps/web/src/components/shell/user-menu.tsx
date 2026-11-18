'use client';

import type { Role } from '@naqsh/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';

import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { ChevronDownIcon } from '@/components/ui/icons';
import { apiRequest } from '@/lib/api';
import { ROLE_LABELS } from '@/lib/i18n/labels';
import { LOGIN_PATH } from '@/lib/routes';

export function UserMenu({
  fullName,
  email,
  roles,
}: {
  fullName: string;
  email: string;
  roles: readonly Role[];
}) {
  const router = useRouter();
  const queryClient = useQueryClient();

  const signOut = async () => {
    try {
      // POST /api/auth/logout is implemented by F3.
      await apiRequest('/api/auth/logout', { method: 'POST' });
    } finally {
      queryClient.clear();
      router.replace(LOGIN_PATH);
    }
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          className="min-w-0 gap-2 px-2 sm:px-3"
          aria-label={`قائمة المستخدم: ${fullName}`}
          data-testid="user-menu-trigger"
        >
          <span className="grid size-7 shrink-0 place-items-center rounded-full bg-accent text-sm font-semibold text-accent-foreground">
            {fullName.trim().charAt(0)}
          </span>
          {/* On phones only the initial shows; the full name is in the menu and the label. */}
          <span className="hidden max-w-40 truncate sm:inline">{fullName}</span>
          <ChevronDownIcon className="opacity-60" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64" data-testid="user-menu">
        <DropdownMenuLabel className="grid gap-1">
          <span>{fullName}</span>
          <bdi dir="ltr" className="text-start text-xs font-normal text-muted-foreground">
            {email}
          </bdi>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuLabel className="flex flex-wrap gap-1 font-normal">
          {roles.map((role) => (
            <span
              key={role}
              className="rounded bg-secondary px-1.5 py-0.5 text-xs text-secondary-foreground"
            >
              {ROLE_LABELS[role]}
            </span>
          ))}
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          variant="destructive"
          onSelect={() => {
            void signOut();
          }}
        >
          تسجيل الخروج
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
