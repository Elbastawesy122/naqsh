'use client';

// Route error boundary (F4): generic Arabic message; details stay in the console/logs (§14.5).
import { Button } from '@/components/ui/button';

export default function RouteError({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <main className="grid min-h-dvh place-items-center p-6">
      <div role="alert" className="grid max-w-md gap-4 text-center">
        <h1 className="text-xl font-semibold">حدث خطأ غير متوقع</h1>
        <p className="text-muted-foreground">حاول مجددًا. إن تكرر الخطأ فتواصل مع مسؤول النظام.</p>
        <Button className="justify-self-center" onClick={reset}>
          إعادة المحاولة
        </Button>
      </div>
    </main>
  );
}
