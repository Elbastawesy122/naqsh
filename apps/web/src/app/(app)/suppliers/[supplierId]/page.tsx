import { SupplierDetail } from '@/features/suppliers/supplier-detail';

export default async function Page({ params }: { params: Promise<{ supplierId: string }> }) {
  const { supplierId } = await params;
  return <SupplierDetail supplierId={supplierId} />;
}
