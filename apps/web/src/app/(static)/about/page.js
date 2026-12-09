import AboutContent from './components/AboutContent';
import { applyCanonical, applyOgImage, withSiteTitle } from '@/lib/server/seo';
import { getSiteInfo } from '@/lib/server/layout';

export async function generateMetadata() {
  const { siteName, siteUrl, siteLogo } = await getSiteInfo();
  const brand = siteName || 'Chợ Link Tổng Hợp';
  const ogTitle = withSiteTitle('Giới thiệu', brand);
  const metadata = {
    title: 'Giới thiệu',
    description:
      'Chợ Link Tổng Hợp — cộng đồng chia sẻ và thảo luận link, SEO và marketing tại Việt Nam. Tìm nguồn đáng tin và trao đổi kinh nghiệm thực chiến.',
    openGraph: {
      title: ogTitle,
      description:
        'Cộng đồng chia sẻ và thảo luận link, SEO và marketing tại Việt Nam.',
      type: 'website',
      siteName: brand,
    },
    twitter: {
      title: ogTitle,
    },
  };
  await applyOgImage(metadata, {
    siteUrl,
    siteLogo,
    alt: brand,
  });
  await applyCanonical(metadata, { path: '/about', siteUrl });
  return metadata;
}

export default function AboutPage() {
  return <AboutContent />;
}
