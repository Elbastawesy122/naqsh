'use client';

import { Card, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { useSession } from '@/lib/query/use-session';

export default function HomePage() {
  const { data } = useSession();
  return (
    <>
      <h1 className="text-2xl font-bold">الرئيسية</h1>
      <Card>
        <CardHeader>
          <CardTitle data-testid="welcome">
            {data === undefined ? 'مرحبًا بك في نقش' : `مرحبًا، ${data.user.fullName}`}
          </CardTitle>
          <CardDescription>
            نظام إدارة المشتريات. تظهر وحدات النظام في القائمة الجانبية عند إطلاق كل منها.
          </CardDescription>
        </CardHeader>
      </Card>
    </>
  );
}
