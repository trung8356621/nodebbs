import AboutContent from './components/AboutContent';
import { applyCanonical, applyOgImage } from '@/lib/server/seo';
import { getSiteInfo } from '@/lib/server/layout';

export async function generateMetadata() {
  const { siteName, siteUrl, siteLogo } = await getSiteInfo();
  const metadata = {
    title: 'Giới thiệu',
    description:
      'Chợ Link Tổng Hợp — cộng đồng chia sẻ và thảo luận link, SEO và marketing tại Việt Nam. Tìm nguồn đáng tin và trao đổi kinh nghiệm thực chiến.',
    openGraph: {
      title: `Giới thiệu | ${siteName || 'Chợ Link Tổng Hợp'}`,
      description:
        'Cộng đồng chia sẻ và thảo luận link, SEO và marketing tại Việt Nam.',
      type: 'website',
      siteName: siteName || 'Chợ Link Tổng Hợp',
    },
  };
  applyOgImage(metadata, {
    siteUrl,
    siteLogo,
    alt: siteName || 'Chợ Link Tổng Hợp',
  });
  await applyCanonical(metadata, { path: '/about', siteUrl });
  return metadata;
}

export default function AboutPage() {
  return <AboutContent />;
}
