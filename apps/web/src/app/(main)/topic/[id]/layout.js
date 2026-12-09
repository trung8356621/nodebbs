import { notFound } from 'next/navigation';
import { getTopicData } from '@/modules/forum/server';

/**
 * Existence check lives in the segment layout so it runs outside the
 * loading.js Suspense boundary. Checking only in page.js after streaming
 * starts leaves HTTP 200 + soft-404 (Next.js App Router behavior).
 */
export default async function TopicIdLayout({ children, params }) {
  const { id } = await params;
  const topic = await getTopicData(id);
  if (!topic) {
    notFound();
  }
  return children;
}
