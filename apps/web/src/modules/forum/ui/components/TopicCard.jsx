'use client';

import { usePbnTranslations } from "@/i18n/useTranslations";
import Link from '@/components/common/Link';
import UserAvatar from '@/components/user/UserAvatar';
import Time from '@/components/common/Time';
import { Badge } from '@/components/ui/badge';
import { MessageSquare, Eye, Lock } from 'lucide-react';
import { cn } from '@/lib/utils';
import { PinnedBadge, SeoActiveBadge, SeoActiveFrame, useSeoActive } from '@/modules/forum/components/topic/SeoActiveMark';
import { buildEncodedPath } from '@/lib/seo-path';
export default function TopicCard({
  topic,
  sort = 'latest'
}) {
  const pbnT = usePbnTranslations();
  const replyCount = Math.max((topic.postCount || 1) - 1, 0);
  const isPinned = topic.isPinned;
  const seoActive = useSeoActive(topic);

  // 根据排序模式决定显示时间
  const displayTime = sort === 'newest' ? topic.createdAt : topic.lastPostAt || topic.createdAt;
  return <SeoActiveFrame active={seoActive}>
    <div className={cn('bg-card border border-border rounded-lg flex items-start gap-3 p-4 hover:bg-muted/60 transition-colors group relative', seoActive && 'border-0 rounded-[calc(var(--radius)-3px)]', isPinned && 'bg-primary/5! dark:bg-primary/10! ring-1 ring-primary/10')}>
      {/* 覆盖层链接：点击卡片跳转帖子详情 */}
      <Link href={`/topic/${topic.id}`} className='absolute inset-0 z-0'>
        <span className='sr-only'>{pbnT("m2452")}</span>
      </Link>

      {/* 用户头像：可独立点击跳转用户主页 */}
      <Link href={`/users/${topic.username}`} className='relative z-10 shrink-0 mt-0.5 hover:opacity-80 transition'>
        <UserAvatar url={topic.userAvatar} name={topic.userName || topic.username} size='sm' frameMetadata={topic.userAvatarFrame?.itemMetadata} />
      </Link>

      <div className='flex-1 min-w-0 relative z-10 pointer-events-none'>
        {/* 标题行：标记 + 标题 */}
        <div className='flex items-center gap-2 min-w-0'>
          <PinnedBadge topic={topic} size="compact" />
          <SeoActiveBadge topic={topic} size="compact" />
          {topic.isClosed && <span className='inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] font-medium bg-muted text-muted-foreground shrink-0'>
              <Lock className='w-3 h-3' />{pbnT("m831")}</span>}
          {topic.approvalStatus === 'pending' && <Badge variant='outline' className='text-chart-5 border-chart-5 text-[10px] h-4 shrink-0'>{pbnT("m379")}</Badge>}
          {topic.approvalStatus === 'rejected' && <Badge variant='outline' className='text-destructive border-destructive text-[10px] h-4 shrink-0'>{pbnT("m434")}</Badge>}
          <h3 className={cn('min-w-0 flex-1 text-sm font-semibold text-foreground truncate group-hover:text-primary transition-colors', isPinned && 'font-bold')}>
            {topic.title}
          </h3>
        </div>

        {/* 元信息行：用户名 / 分类 / 时间 */}
        <div className='flex items-center gap-2 mt-1 text-xs text-muted-foreground'>
          <Link href={`/users/${topic.username}`} className='text-foreground/70 font-medium hover:text-primary transition-colors pointer-events-auto'>
            {topic.userName || topic.username}
          </Link>
          {topic.categoryName && <>
              <span className='text-border/60'>/</span>
              <Link href={buildEncodedPath('categories', topic.categorySlug)} className='hover:text-primary transition-colors pointer-events-auto'>
                {topic.categoryName}
              </Link>
            </>}
          <span className='text-border/60'>/</span>
          <Time date={displayTime} fromNow className='text-[11px]' />
        </div>
      </div>

      {/* 右侧统计 */}
      <div className='flex items-center gap-3 text-xs text-muted-foreground shrink-0 pt-0.5'>
        <span className='inline-flex items-center gap-0.5'>
          <MessageSquare className='w-3 h-3' />
          {replyCount}
        </span>
        {topic.viewCount > 0 && <span className='hidden sm:inline-flex items-center gap-0.5'>
            <Eye className='w-3 h-3' />
            {topic.viewCount}
          </span>}
      </div>
    </div>
  </SeoActiveFrame>;
}
