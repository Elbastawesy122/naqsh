import { LegacyDetail } from '@/features/legacy/legacy-detail';

export default async function Page({ params }: { params: Promise<{ legacyRequestId: string }> }) {
  const { legacyRequestId } = await params;
  return <LegacyDetail legacyRequestId={legacyRequestId} />;
}
