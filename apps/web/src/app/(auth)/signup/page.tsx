import type { Metadata } from 'next';

import { SignupFlow } from '@/features/auth/signup-form';

export const metadata: Metadata = { title: 'إنشاء حساب — نقش' };

export default function SignupPage() {
  return <SignupFlow />;
}
