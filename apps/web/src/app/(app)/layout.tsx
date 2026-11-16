// Every module route lives in this group and gets the shared shell (F4).
// Module phases add their own folders here: src/app/(app)/<module>/...
import type { ReactNode } from 'react';

import { AppShell } from '@/components/shell/app-shell';

export default function AppLayout({ children }: { children: ReactNode }) {
  return <AppShell>{children}</AppShell>;
}
