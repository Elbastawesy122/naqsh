import type { Metadata } from 'next';

import { ForgotPassword } from '@/features/auth/link-forms';

export const metadata: Metadata = { title: 'نسيت كلمة المرور — نقش' };

export default function ForgotPasswordPage() {
  return <ForgotPassword />;
}
