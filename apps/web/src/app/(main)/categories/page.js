import { getPbnTranslations } from "@/i18n/server";
import { getCategoriesTree } from '@/modules/forum/server';
import { CategoriesView } from '@/modules/forum/ui';
import { applyCanonical } from '@/lib/server/seo';
export async function generateMetadata() {
  const pbnT = await getPbnTranslations();
  const metadata = {
    title: pbnT("m44"),
    description: pbnT("m45")
  };
  await applyCanonical(metadata, {
    path: '/categories'
  });
  return metadata;
}
export default async function CategoriesPage() {
  const pbnT = await getPbnTranslations();
  const categories = await getCategoriesTree(pbnT);
  return <CategoriesView categories={categories} />;
}
