// Component gallery for visual RTL review (F4, T-10). Shown in local development and Preview
// deployments (which exist for visual review, §18.2); never in Production.
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { UiGallery } from './ui-gallery';

export const metadata: Metadata = { title: 'معرض المكونات' };

export default function UiGalleryPage() {
  if (process.env['VERCEL_ENV'] === 'production') notFound();
  return <UiGallery />;
}
