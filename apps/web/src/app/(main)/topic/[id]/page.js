import { notFound } from 'next/navigation';
import { getTopicData, getPostsData } from '@/modules/forum/server';
import { getRewardEnabledStatus, getRewardStats } from '@/extensions/rewards/server';
import { getSiteInfo } from '@/lib/server/layout';
import { applyCanonical } from '@/lib/server/seo';
import { TopicView } from '@/modules/forum/ui';

// 生成页面元数据（SEO优化）
export async function generateMetadata({ params, searchParams }) {
  const { id } = await params;
  const resolvedSearchParams = await searchParams;
  const page = parseInt(resolvedSearchParams?.p, 10) || 1;
  const [topic, { siteName, siteUrl, siteLogo }] = await Promise.all([
    getTopicData(id),
    getSiteInfo(),
  ]);

  if (!topic) {
    return {
      title: '话题不存在',
      robots: { index: false, follow: false },
    };
  }

  // 提取纯文本内容作为描述（去除Markdown标记）
  const description =
    topic.content?.replace(/[#*`\[\]]/g, '').substring(0, 160) || '';

  const metadata = {
    title: `${topic.title} - 话题详情`,
    description,
    openGraph: {
      title: topic.title,
      description,
      type: 'article',
      siteName,
      publishedTime: topic.createdAt,
      modifiedTime: topic.updatedAt,
      authors: [topic.userName || topic.username],
    },
    twitter: {
      card: 'summary',
      title: topic.title,
      description,
    },
  };

  // 有 siteUrl 时添加图片；canonical / og:url 由 applyCanonical 统一生成
  if (siteUrl) {
    const ogImageUrl = siteLogo.startsWith('http') ? siteLogo : `${siteUrl}${siteLogo}`;
    metadata.openGraph.images = [{ url: ogImageUrl, alt: siteName }];
    metadata.twitter.images = [ogImageUrl];
  }

  // Page 1 → /topic/:id；page>1 → /topic/:id?p=N（不机械指向首页或第一页）
  await applyCanonical(metadata, {
    path: `/topic/${id}`,
    page,
    siteUrl,
  });

  return metadata;
}

// 主页面组件（服务端组件）
export default async function TopicDetailPage({ params, searchParams }) {
  const { id } = await params;
  const resolvedSearchParams = await searchParams;
  const currentPage = parseInt(resolvedSearchParams.p) || 1;
  const LIMIT = 20;

  // 优化：先获取话题数据（利用 React cache 与 generateMetadata 的请求去重）
  const topic = await getTopicData(id);

  // 话题不存在，立即返回 404，避免浪费 posts 请求
  if (!topic) {
    notFound();
  }

  // 优化：并行获取回复数据和积分系统状态
  const [postsData, isRewardEnabled] = await Promise.all([
    getPostsData(id, currentPage, LIMIT),
    getRewardEnabledStatus()
  ]);

  const posts = postsData.items || [];
  const totalPosts = postsData.total || 0;
  const totalPages = Math.ceil(totalPosts / LIMIT);

  // 获取打赏统计（需要 posts 数据，无法并行）
  const initialRewardStats = isRewardEnabled 
    ? await getRewardStats(topic, posts) 
    : {};


  return (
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
  );
}
