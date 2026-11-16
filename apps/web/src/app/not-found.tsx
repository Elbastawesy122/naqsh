import Link from 'next/link';

import { Button } from '@/components/ui/button';

export default function NotFound() {
  return (
    <main className="grid min-h-dvh place-items-center p-6">
      <div className="grid max-w-md gap-4 text-center">
        <p className="text-5xl font-bold text-primary">404</p>
        <h1 className="text-xl font-semibold">الصفحة غير موجودة</h1>
        <p className="text-muted-foreground">تحقق من الرابط أو عد إلى الصفحة الرئيسية.</p>
        <Button asChild className="justify-self-center">
          <Link href="/">العودة إلى الرئيسية</Link>
        </Button>
      </div>
    </main>
  );
}
