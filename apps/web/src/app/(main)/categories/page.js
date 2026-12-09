import { getPbnTranslations } from "@/i18n/server";
import { getCategoriesTree } from '@/modules/forum/server';
import { CategoriesView } from '@/modules/forum/ui';
import { applyCanonical, applyOgImage } from '@/lib/server/seo';
import { getSiteInfo } from '@/lib/server/layout';
export async function generateMetadata() {
  const pbnT = await getPbnTranslations();
  const { siteName, siteUrl, siteLogo } = await getSiteInfo(pbnT);
  const metadata = {
    title: pbnT("m44"),
    description: pbnT("m45"),
    openGraph: {
      title: pbnT("m44"),
      description: pbnT("m45"),
      type: 'website',
      siteName,
    },
  };
  await applyOgImage(metadata, { siteUrl, siteLogo, alt: siteName || pbnT("m44") });
  await applyCanonical(metadata, {
    path: '/categories',
    siteUrl,
  });
  return metadata;
}
export default async function CategoriesPage() {
  const pbnT = await getPbnTranslations();
  const categories = await getCategoriesTree(pbnT);
  return <CategoriesView categories={categories} />;
}
