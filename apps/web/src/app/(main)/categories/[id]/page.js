import { getPbnTranslations } from "@/i18n/server";
import { notFound } from 'next/navigation';
import { getCategoryBySlug, getTopicsData } from '@/modules/forum/server';
import { CategoryView } from '@/modules/forum/ui';
import { applyCanonical, applyOgImage, buildEncodedPath, decodePathSegment, toAbsoluteUrl } from '@/lib/server/seo';
import { getSiteInfo } from '@/lib/server/layout';
import { JsonLd } from '@/components/seo/JsonLd';

// 生成页面元数据
export async function generateMetadata({
  params,
  searchParams
}) {
  const pbnT = await getPbnTranslations();
  const {
    id: rawSlug
  } = await params;
  const slug = decodePathSegment(rawSlug);
  const resolvedSearchParams = await searchParams;
  const page = parseInt(resolvedSearchParams?.p, 10) || 1;
  const sort = resolvedSearchParams?.sort || 'latest';
  const category = await getCategoryBySlug(slug, pbnT);
  if (!category) {
    notFound();
  }
  const { siteName, siteUrl, siteLogo } = await getSiteInfo(pbnT);
  const description = category.description || pbnT("m47", {
    arg0: category.name
  });
  const metadata = {
    title: `${category.name}`,
    description,
    openGraph: {
      title: category.name,
      description,
      type: 'website',
      siteName,
    }
  };
  await applyOgImage(metadata, { siteUrl, siteLogo, alt: siteName || category.name });
  await applyCanonical(metadata, {
    path: `/categories/${slug}`,
    page,
    siteUrl,
    query: sort !== 'latest' ? {
      sort
    } : undefined
  });
  return metadata;
}
export default async function CategoryPage({
  params,
  searchParams
}) {
  const pbnT = await getPbnTranslations();
  const {
    id: rawSlug
  } = await params;
  const slug = decodePathSegment(rawSlug);
  const resolvedParams = await searchParams;
  const page = parseInt(resolvedParams.p) || 1;
  const sort = resolvedParams.sort || 'latest';
  const LIMIT = 20;
  const category = await getCategoryBySlug(slug, pbnT);
  if (!category) {
    notFound();
  }
  const [{ siteName, siteUrl }, data] = await Promise.all([
    getSiteInfo(pbnT),
    getTopicsData({
      page,
      sort,
      categoryId: category.id,
      limit: LIMIT
    }, pbnT),
  ]);
  const totalPages = Math.ceil(data.total / LIMIT);
  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      {
        '@type': 'ListItem',
        position: 1,
        name: siteName || 'Home',
        item: siteUrl ? `${siteUrl}/` : undefined,
      },
      {
        '@type': 'ListItem',
        position: 2,
        name: category.name,
        item: toAbsoluteUrl(siteUrl, buildEncodedPath('categories', slug)),
      },
    ],
  };
  return (
    <>
      <JsonLd data={jsonLd} />
      <CategoryView category={category} sort={sort} data={data} page={page} totalPages={totalPages} limit={LIMIT} />
    </>
  );
}
