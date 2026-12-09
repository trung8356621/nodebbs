import { getCategoriesTree } from '@/modules/forum/server';
import { CategoriesView } from '@/modules/forum/ui';
import { applyCanonical } from '@/lib/server/seo';

export async function generateMetadata() {
  const metadata = {
    title: '分类',
    description: '浏览所有话题分类，发现感兴趣的内容。',
  };
  await applyCanonical(metadata, { path: '/categories' });
  return metadata;
}

export default async function CategoriesPage() {
  const categories = await getCategoriesTree();

  return (
    <CategoriesView categories={categories} />
  );
}
