import { RequestEdit } from '@/features/requests/request-detail';

export default async function Page({ params }: { params: Promise<{ requestNo: string }> }) {
  const { requestNo } = await params;
  return <RequestEdit requestNo={requestNo} />;
}
