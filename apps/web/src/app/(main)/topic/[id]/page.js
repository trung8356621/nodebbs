import { getPbnTranslations } from '@/i18n/server';
import { notFound } from 'next/navigation';
import { getTopicData, getPostsData } from '@/modules/forum/server';
import { getRewardEnabledStatus, getRewardStats } from '@/extensions/rewards/server';
import { getSiteInfo } from '@/lib/server/layout';
import {
  applyCanonical,
  applyOgImage,
  buildEncodedPath,
  buildMetaDescription,
  buildTopicDocumentTitle,
  extractFirstImageUrl,
  toAbsoluteUrl,
  withSiteTitle,
} from '@/lib/server/seo';
import { JsonLd } from '@/components/seo/JsonLd';
import { TopicView } from '@/modules/forum/ui';

export async function generateMetadata({ params, searchParams }) {
  const pbnT = await getPbnTranslations();
  const { id } = await params;
  const resolvedSearchParams = await searchParams;
  const page = parseInt(resolvedSearchParams?.p, 10) || 1;

  let topic = null;
  try {
    topic = await getTopicData(id, pbnT);
  } catch (error) {
    console.error(`[topic metadata] /topics/${id}`, error);
    throw error;
  }
  if (!topic) {
    notFound();
  }

  const { siteName, siteUrl, siteLogo } = await getSiteInfo(pbnT);
  const description = buildMetaDescription(topic.content);
  const firstImage = extractFirstImageUrl(topic.content, siteUrl);
  const ogTitle = withSiteTitle(topic.title, siteName);

  const metadata = {
    title: buildTopicDocumentTitle(topic.title, siteName),
    description,
    openGraph: {
      title: ogTitle,
      description,
      type: 'article',
      siteName,
      publishedTime: topic.createdAt,
      modifiedTime: topic.updatedAt,
      authors: [topic.userName || topic.username],
    },
    twitter: {
      card: 'summary_large_image',
      title: ogTitle,
      description,
    },
  };

  await applyOgImage(metadata, {
    imageUrl: firstImage,
    siteUrl,
    siteLogo,
    alt: siteName || topic.title,
    verifyImage: Boolean(firstImage),
  });

  await applyCanonical(metadata, {
    path: `/topic/${id}`,
    page,
    siteUrl,
  });
  return metadata;
}

export default async function TopicDetailPage({ params, searchParams }) {
  const pbnT = await getPbnTranslations();
  const { id } = await params;
  const resolvedSearchParams = await searchParams;
  const currentPage = parseInt(resolvedSearchParams.p) || 1;
  const LIMIT = 20;

  let topic;
  try {
    topic = await getTopicData(id, pbnT);
  } catch (error) {
    console.error(`[topic page] /topics/${id}`, error);
    throw error;
  }
  if (!topic) {
    notFound();
  }

  const [{ siteName, siteUrl }, postsData, isRewardEnabled] = await Promise.all([
    getSiteInfo(pbnT),
    getPostsData(id, currentPage, LIMIT, pbnT),
    getRewardEnabledStatus(pbnT),
  ]);
  const posts = postsData.items || [];
  const totalPosts = postsData.total || 0;
  const totalPages = Math.ceil(totalPosts / LIMIT);
  const initialRewardStats = isRewardEnabled
    ? await getRewardStats(topic, posts, pbnT)
    : {};

  const topicUrl = toAbsoluteUrl(siteUrl, `/topic/${id}`);
  const jsonLd = [
    {
      '@context': 'https://schema.org',
      '@type': 'DiscussionForumPosting',
      headline: topic.title,
      articleBody: buildMetaDescription(topic.content, 500) || undefined,
      author: {
        '@type': 'Person',
        name: topic.userName || topic.username || 'User',
      },
      datePublished: topic.createdAt,
      dateModified: topic.updatedAt || topic.createdAt,
      url: topicUrl,
      commentCount: Number(topic.postCount || totalPosts || 0),
      interactionStatistic: {
        '@type': 'InteractionCounter',
        interactionType: 'https://schema.org/CommentAction',
        userInteractionCount: Number(topic.postCount || totalPosts || 0),
      },
    },
    {
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: [
        {
          '@type': 'ListItem',
          position: 1,
          name: siteName || 'Home',
          item: siteUrl ? `${siteUrl}/` : undefined,
        },
        topic.categorySlug
          ? {
              '@type': 'ListItem',
              position: 2,
              name: topic.categoryName || topic.categorySlug,
              item: siteUrl
                ? toAbsoluteUrl(siteUrl, buildEncodedPath('categories', topic.categorySlug))
                : undefined,
            }
          : null,
        {
          '@type': 'ListItem',
          position: topic.categorySlug ? 3 : 2,
          name: topic.title,
          item: topicUrl,
        },
      ].filter(Boolean),
    },
  ];

  return (
    <>
      <JsonLd data={jsonLd} />
      <TopicView
        topic={topic}
        initialPosts={posts}
        totalPosts={totalPosts}
        totalPages={totalPages}
        currentPage={currentPage}
        limit={LIMIT}
        initialRewardStats={initialRewardStats}
        initialIsRewardEnabled={isRewardEnabled}
      />
    </>
  );
}
