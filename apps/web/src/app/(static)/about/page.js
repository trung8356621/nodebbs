import AboutContent from './components/AboutContent';
import { applyCanonical } from '@/lib/server/seo';

export async function generateMetadata() {
  const metadata = {
    title: '关于',
    description: 'NodeBBS 是一个开源、现代化、支持一键部署的论坛系统，由 Next.js 和 Node.js 驱动。',
  };
  await applyCanonical(metadata, { path: '/about' });
  return metadata;
}

export default function AboutPage() {
  return <AboutContent />;
}
