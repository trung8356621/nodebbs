import { getPbnTranslations } from '@/i18n/server';
import { notFound } from 'next/navigation';
import { getTopicData } from '@/modules/forum/server';

/**
 * Existence check lives in the segment layout so it runs outside the
 * loading.js Suspense boundary. Checking only in page.js after streaming
 * starts leaves HTTP 200 + soft-404 (Next.js App Router behavior).
 * Proxy also rewrites missing topics to /not-found-render; this is defense
 * in depth for soft-200 from loading.js.
 */
export default async function TopicIdLayout({ children, params }) {
  const pbnT = await getPbnTranslations();
  const { id } = await params;
  const topic = await getTopicData(id, pbnT);
  if (!topic) {
    notFound();
  }
  return children;
}
