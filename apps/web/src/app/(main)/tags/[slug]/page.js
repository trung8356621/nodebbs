import { getPbnTranslations } from '@/i18n/server';
import { notFound } from 'next/navigation';
import { getTopicsData, getTagData } from '@/modules/forum/server';
import { TagView } from '@/modules/forum/ui';
import { applyCanonical, applyOgImage } from '@/lib/server/seo';
import { getSiteInfo } from '@/lib/server/layout';

export async function generateMetadata({ params, searchParams }) {
  const pbnT = await getPbnTranslations();
  const resolvedParams = await params;
  const resolvedSearchParams = await searchParams;
  const page = parseInt(resolvedSearchParams?.p, 10) || 1;
  const sort = resolvedSearchParams?.sort || 'latest';
  const tag = await getTagData(resolvedParams.slug, pbnT);
  if (!tag) {
    notFound();
  }

  const list = await getTopicsData({
    page: 1,
    sort: 'latest',
    limit: 1,
    tag: resolvedParams.slug,
  }, pbnT);
  const empty = Number(list?.total || 0) < 1;

  const { siteName, siteUrl, siteLogo } = await getSiteInfo(pbnT);
  const metadata = {
    title: pbnT('m83', { arg0: tag.name }),
    description: tag.description || pbnT('m84', { arg0: tag.name }),
    robots: empty ? { index: false, follow: true } : undefined,
    openGraph: {
      title: tag.name,
      description: tag.description || pbnT('m84', { arg0: tag.name }),
      type: 'website',
      siteName,
    },
  };
  applyOgImage(metadata, { siteUrl, siteLogo, alt: siteName || tag.name });
  await applyCanonical(metadata, {
    path: `/tags/${resolvedParams.slug}`,
    page,
    siteUrl,
    query: sort !== 'latest' ? { sort } : undefined,
  });
  return metadata;
}

export default async function TagTopicListPage({ params, searchParams }) {
  const pbnT = await getPbnTranslations();
  const resolvedParams = await params;
  const resolvedSearchParams = await searchParams;
  const page = parseInt(resolvedSearchParams.p) || 1;
  const sort = resolvedSearchParams.sort || 'latest';
  const LIMIT = 50;
  const slug = resolvedParams.slug;
  const [tag, data] = await Promise.all([
    getTagData(slug, pbnT),
    getTopicsData({
      page,
      sort,
      limit: LIMIT,
      tag: slug,
    }, pbnT),
  ]);
  if (!tag) {
    notFound();
  }
  const totalPages = Math.ceil(data.total / LIMIT);
  return (
    <TagView
      tag={tag}
      sort={sort}
      data={data}
      page={page}
      totalPages={totalPages}
      limit={LIMIT}
    />
  );
}
