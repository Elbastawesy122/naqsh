'use client';

// Administration landing (A1). Shows only the areas the user's roles can use; the API enforces
// every permission regardless.
import { permissionsOf, type Permission } from '@naqsh/contracts';
import Link from 'next/link';

import { ComingSoonBadge } from '@/components/shared/coming-soon-badge';
import { Card, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { useSession } from '@/lib/query/use-session';

const AREAS: readonly {
  href: string;
  title: string;
  description: string;
  permission: Permission;
  comingSoon?: boolean;
}[] = [
  {
    href: '/admin/users',
    title: 'المستخدمون',
    description: 'الدعوات، والإيقاف، والأدوار العادية، وروابط الدخول.',
    permission: 'users.manage',
  },
  {
    href: '/admin/requests',
    title: 'الطلبات الإدارية',
    description: 'منح الأدوار الحساسة وإعادة تفعيل المشاريع (اعتماد الإدارة العليا).',
    permission: 'admin_requests.read',
  },
  {
    href: '/admin/departments',
    title: 'الأقسام',
    description: 'القائمة المرجعية للأقسام (EX-05).',
    permission: 'projects.manage',
  },
  {
    href: '/admin/settings',
    title: 'الإعدادات',
    description: 'القيم القابلة للضبط CFG-02 إلى CFG-15.',
    permission: 'settings.manage',
  },
  {
    href: '/admin/integration',
    title: 'التكامل مع n8n',
    description: 'حالة توصيل الإشعارات، وإعادة إرسال الأحداث المتعثرة، وإخفاقات الـ Workflows.',
    permission: 'integration.manage',
  },
  {
    href: '/admin/ai',
    title: 'الذكاء الاصطناعي',
    description: 'ميزات الذكاء الاصطناعي مخطط لها وغير متاحة حاليًا.',
    permission: 'ai.manage_capabilities',
    comingSoon: true,
  },
];

export default function AdminPage() {
  const granted = new Set(permissionsOf(useSession().data?.user.roles ?? []));
  return (
    <div className="grid gap-4">
      <h1 className="text-2xl font-bold">الإدارة</h1>
      <div className="grid gap-4 md:grid-cols-3">
        {AREAS.filter((area) => granted.has(area.permission)).map((area) => (
          <Link key={area.href} href={area.href}>
            <Card className="h-full transition-colors hover:bg-accent">
              <CardHeader>
                <CardTitle className="flex flex-wrap items-center gap-2">
                  {area.title}
                  {area.comingSoon ? <ComingSoonBadge /> : null}
                </CardTitle>
                <CardDescription>{area.description}</CardDescription>
              </CardHeader>
            </Card>
          </Link>
        ))}
      </div>
    </div>
  );
}
