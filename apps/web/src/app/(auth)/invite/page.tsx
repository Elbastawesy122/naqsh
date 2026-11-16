import type { Metadata } from 'next';

import { AcceptInvitation } from '@/features/auth/link-forms';

export const metadata: Metadata = { title: 'قبول الدعوة — نقش', referrer: 'no-referrer' };

export default function InvitePage() {
  return <AcceptInvitation />;
}
