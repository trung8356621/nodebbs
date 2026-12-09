import { getPbnTranslations } from "@/i18n/server";
import { getTagsData } from '@/modules/forum/server';
import { TagsView } from '@/modules/forum/ui';
import { applyCanonical, applyOgImage } from '@/lib/server/seo';
import { getSiteInfo } from '@/lib/server/layout';
export async function generateMetadata() {
  const pbnT = await getPbnTranslations();
  const { siteName, siteUrl, siteLogo } = await getSiteInfo(pbnT);
  const metadata = {
    title: pbnT("m80"),
    description: pbnT("m81"),
    openGraph: {
      title: pbnT("m80"),
      description: pbnT("m81"),
      type: 'website',
      siteName,
    },
  };
  await applyOgImage(metadata, { siteUrl, siteLogo, alt: siteName || pbnT("m80") });
  await applyCanonical(metadata, {
    path: '/tags',
    siteUrl,
  });
  return metadata;
}
export default async function TagsPage() {
  const pbnT = await getPbnTranslations();
  const tags = await getTagsData({
    limit: 500
  }, pbnT);
  return <TagsView tags={tags} />;
}
