import { getPbnTranslations } from "@/i18n/server";
import { runtimeTranslate as pbnRuntimeT } from "@/i18n/translate";
import { getTopicsData } from '@/modules/forum/server';
import { HomeView } from '@/modules/forum/ui';
import { applyCanonical, applyOgImage } from '@/lib/server/seo';
import { getSiteInfo } from '@/lib/server/layout';
import { JsonLd } from '@/components/seo/JsonLd';

// 页面标题映射
const PAGE_OPTS = (pbnT = pbnRuntimeT) => ({
  latest: {
    title: pbnT("m56"),
    description: pbnT("m57")
  },
  newest: {
    title: pbnT("m58"),
    description: pbnT("m59")
  },
  popular: {
    title: pbnT("m60"),
    description: pbnT("m61")
  },
  trending: {
    title: pbnT("m62"),
    description: pbnT("m63")
  }
});

// 生成页面元数据（SEO优化）
export async function generateMetadata({
  searchParams
}) {
  const pbnT = await getPbnTranslations();
  const resolvedParams = await searchParams;
  const sort = resolvedParams.sort || 'latest';
  const page = parseInt(resolvedParams.p, 10) || 1;
  const {
    title
  } = PAGE_OPTS(pbnT)[sort] || PAGE_OPTS(pbnT).latest;
  const { siteName, siteUrl, siteLogo, siteDescription } = await getSiteInfo(pbnT);
  const metadata = {
    description: PAGE_OPTS(pbnT)[sort]?.description || siteDescription,
    openGraph: {
      title,
      description: PAGE_OPTS(pbnT)[sort]?.description || siteDescription,
      type: 'website',
      siteName,
    }
  };
  await applyOgImage(metadata, { siteUrl, siteLogo, alt: siteName });
  // Page 1 of default sort → `/`; other sorts / pages are self-canonical (not forced to home).
  await applyCanonical(metadata, {
    path: '/',
    page,
    siteUrl,
    query: sort !== 'latest' ? {
      sort
    } : undefined
  });
  return metadata;
}

// 主页面组件（服务端组件）
export default async function HomePage({
  searchParams
}) {
  const pbnT = await getPbnTranslations();
  const resolvedParams = await searchParams;
  const page = parseInt(resolvedParams.p) || 1;
  const sort = resolvedParams.sort || 'latest';
  const LIMIT = 50;
  const {
    title,
    description
  } = PAGE_OPTS(pbnT)[sort] || PAGE_OPTS(pbnT).latest;
  const [{ siteName, siteUrl, siteLogo, siteDescription }, data] = await Promise.all([
    getSiteInfo(pbnT),
    getTopicsData({
      page,
      sort,
      limit: LIMIT
    }, pbnT),
  ]);
  const totalPages = Math.ceil(data.total / LIMIT);
  const jsonLd = [
    {
      '@context': 'https://schema.org',
      '@type': 'WebSite',
      name: siteName,
      url: siteUrl ? `${siteUrl}/` : undefined,
      description: siteDescription || description,
      potentialAction: {
        '@type': 'SearchAction',
        target: siteUrl ? `${siteUrl}/search?q={search_term_string}` : undefined,
        'query-input': 'required name=search_term_string',
      },
    },
    {
      '@context': 'https://schema.org',
      '@type': 'Organization',
      name: siteName,
      url: siteUrl ? `${siteUrl}/` : undefined,
      logo: siteUrl && siteLogo
        ? (siteLogo.startsWith('http') ? siteLogo : `${siteUrl}${siteLogo}`)
        : undefined,
    },
  ];
  return (
    <>
      <JsonLd data={jsonLd} />
      <HomeView title={title} description={description} sort={sort} data={data} page={page} totalPages={totalPages} limit={LIMIT} />
    </>
  );
}
