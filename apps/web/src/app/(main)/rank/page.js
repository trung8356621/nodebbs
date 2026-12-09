import { request, getCurrentUser } from '@/lib/server/api';
import { getDefaultCurrencyName } from '@/extensions/ledger/server';
import { RankView } from '@/modules/forum/ui';
import { applyCanonical } from '@/lib/server/seo';

export async function generateMetadata() {
  const metadata = {
    title: '排行榜',
    description: '查看社区活跃用户和财富榜单。',
  };
  await applyCanonical(metadata, { path: '/rank' });
  return metadata;
}

export default async function RankPage({ searchParams }) {
  const { type } = await searchParams;
  const rankType = type || 'balance';

  const [currentUser, currencyName, rankData] = await Promise.all([
    getCurrentUser(),
    getDefaultCurrencyName(),
    request(`/rewards/rank?limit=50&type=${rankType}`).catch(e => {
      console.error("Fetch ranking failed", e);
      return { items: [] };
    }),
  ]);

  const ranking = rankData?.items || [];


  return (
    <RankView
      rankType={rankType}
      currentUserId={currentUser?.id}
      currencyName={currencyName}
      ranking={ranking}
    />
  );
}
