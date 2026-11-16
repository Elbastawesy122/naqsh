import type { Metadata } from 'next';

import { ResetPassword } from '@/features/auth/link-forms';

export const metadata: Metadata = {
  title: 'إعادة تعيين كلمة المرور — نقش',
  referrer: 'no-referrer',
};

export default function ResetPasswordPage() {
  return <ResetPassword />;
}
