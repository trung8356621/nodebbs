'use client';

import Link from 'next/link';
import { usePbnTranslations } from '@/i18n/useTranslations';
import { MessageCircle, Link2, ShieldCheck, Users, Search, ArrowRight } from 'lucide-react';

const FEATURES = [
  {
    icon: Link2,
    title: 'Chợ link thực chiến',
    description:
      'Nơi cộng đồng chia sẻ, đánh giá và thảo luận các nguồn link, kênh phân phối và kinh nghiệm SEO/marketing hữu ích.',
  },
  {
    icon: MessageCircle,
    title: 'Thảo luận có kiểm duyệt',
    description:
      'Bài viết đi qua quy trình duyệt để giảm nội dung ảo, spam và giữ chất lượng thảo luận cho thành viên.',
  },
  {
    icon: Users,
    title: 'Cộng đồng thành viên',
    description:
      'Theo dõi chuyên mục, gắn thẻ chủ đề và tương tác với người dùng khác qua bài viết, trả lời và hồ sơ công khai.',
  },
  {
    icon: ShieldCheck,
    title: 'Minh bạch & an toàn hơn',
    description:
      'Chính sách liên kết, phân quyền và công cụ điều hành giúp hạn chế nội dung gây hại, bảo vệ trải nghiệm đọc.',
  },
];

export default function AboutContent() {
  const pbnT = usePbnTranslations();

  return (
    <div className="mx-auto max-w-4xl px-4 py-10 sm:px-6 lg:px-8">
      <header className="mb-10 space-y-4">
        <p className="text-sm font-medium text-primary">Giới thiệu</p>
        <h1 className="text-3xl font-bold tracking-tight sm:text-4xl">
          Chợ Link Tổng Hợp
        </h1>
        <p className="max-w-3xl text-lg leading-relaxed text-muted-foreground">
          Diễn đàn dành cho cộng đồng chia sẻ và thảo luận link, SEO và marketing
          tại Việt Nam. Mục tiêu của chúng tôi là giúp mọi người tìm được nguồn
          đáng tin, trao đổi kinh nghiệm thực tế và xây dựng kết nối lâu dài.
        </p>
      </header>

      <section className="mb-12 grid gap-4 sm:grid-cols-2">
        {FEATURES.map(({ icon: Icon, title, description }) => (
          <div
            key={title}
            className="rounded-2xl border border-border/60 bg-card p-6 shadow-sm"
          >
            <div className="mb-4 inline-flex rounded-xl bg-primary/10 p-2.5 text-primary">
              <Icon className="h-5 w-5" />
            </div>
            <h2 className="mb-2 text-lg font-semibold">{title}</h2>
            <p className="text-sm leading-relaxed text-muted-foreground">
              {description}
            </p>
          </div>
        ))}
      </section>

      <section className="rounded-2xl border border-border/60 bg-muted/30 p-6 sm:p-8">
        <div className="mb-4 inline-flex rounded-xl bg-primary/10 p-2.5 text-primary">
          <Search className="h-5 w-5" />
        </div>
        <h2 className="mb-3 text-xl font-semibold">Bắt đầu tham gia</h2>
        <p className="mb-6 max-w-2xl text-muted-foreground">
          Duyệt chuyên mục, theo dõi thẻ đang nóng hoặc tạo tài khoản để đăng bài
          và trả lời thảo luận. Nội dung công khai được tối ưu để người dùng và
          công cụ tìm kiếm dễ tìm thấy chủ đề hữu ích.
        </p>
        <div className="flex flex-wrap gap-3">
          <Link
            href="/"
            className="inline-flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground"
          >
            Xem chủ đề mới
            <ArrowRight className="h-4 w-4" />
          </Link>
          <Link
            href="/categories"
            className="inline-flex items-center gap-2 rounded-lg border border-border px-4 py-2 text-sm font-medium"
          >
            {pbnT('m44') || 'Chuyên mục'}
          </Link>
          <Link
            href="/auth/register"
            className="inline-flex items-center gap-2 rounded-lg border border-border px-4 py-2 text-sm font-medium"
          >
            Đăng ký
          </Link>
        </div>
      </section>
    </div>
  );
}
