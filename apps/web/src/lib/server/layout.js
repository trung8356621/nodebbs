import { getPbnTranslations } from "@/i18n/server";
import { runtimeTranslate as pbnRuntimeT } from "@/i18n/translate";
import { request, getCurrentUser } from './api';
import { cache } from 'react';
import { THEMES, FONT_SIZES, DEFAULT_THEME, DEFAULT_FONT_SIZE, STORAGE_KEYS } from '@/config/theme.config';

// ============ 常量 ============
const DEFAULT_SITE_NAME = 'NodeBBS';
const DEFAULT_SITE_DESCRIPTION = (pbnT = pbnRuntimeT) => pbnT("m2200");
const DEFAULT_SITE_LOGO = '/logo.svg';
const DEFAULT_FAVICON = '/favicon.ico';
const DEFAULT_APPLE_TOUCH_ICON = '/apple-touch-icon.png';
export const getApiInfo = cache(async () => {
  const pbnT = await getPbnTranslations();
  return await request('/', undefined, pbnT);
});

/**
 * Deduped per React request — generateMetadata + getLayoutData + getSiteInfo
 * must share one /settings round-trip (no retry storm).
 */
export const getCachedSettings = cache(async () => {
  const pbnT = await getPbnTranslations();
  return await request('/settings', undefined, pbnT);
});

// ============ 主函数 ============

/**
 * 获取 RootLayout 所需的数据
 * 包括：系统设置、API 信息、当前用户
 */
export async function getLayoutData(pbnT = pbnRuntimeT) {
  // 外壳数据：每个请求独立兜底——任一端点失败（含 429）都不影响其它，
  // 且不会让限速接管整页外壳。根布局必须无条件渲染，故此处吞掉一切错误。
  const swallow = label => error => {
    // 限速(429)是预期情形，已由页面错误边界向用户呈现 RateLimitView，
    // 外壳无需重复报错刷屏；其余真实错误（5xx/网络等）照常记录。
    if (error?.status !== 429) {
      console.error(`[layout] ${label}`, error);
    }
    return null;
  };
  const [settings, apiInfo, currenciesData] = await Promise.all([
    getCachedSettings().catch(swallow('/settings')),
    getApiInfo().catch(swallow('/')),
    request('/ledger/active-currencies', undefined, pbnT).catch(swallow('/ledger/active-currencies')),
  ]);
  const activeCurrencies = Array.isArray(currenciesData) ? currenciesData : [];

  // 获取当前用户 (SSR)
  const user = await getCurrentUser(pbnT);
  return {
    settings,
    apiInfo,
    user,
    activeCurrencies
  };
}

/**
 * 生成 RootLayout 的 Metadata
 * 包含完整的 SEO 优化：Open Graph、Twitter Cards 等
 *
 * On API 429/5xx/network failure: return safe fallback metadata once — no retries.
 * When API is healthy, SEO fields are unchanged (same /settings source as layout).
 */
export async function getLayoutMetadata(pbnT = pbnRuntimeT) {
  let siteName = DEFAULT_SITE_NAME;
  let siteDescription = DEFAULT_SITE_DESCRIPTION(pbnT);
  let siteLogo = DEFAULT_SITE_LOGO;
  let favicon = DEFAULT_FAVICON;
  let appleTouchIcon = DEFAULT_APPLE_TOUCH_ICON;
  let siteKeywords = '';
  let siteUrl = '';
  try {
    const settings = await getCachedSettings();
    if (settings?.site_name?.value) {
      siteName = settings.site_name.value;
    }
    if (settings?.site_description?.value) {
      siteDescription = settings.site_description.value;
    }
    if (settings?.site_logo?.value) {
      siteLogo = settings.site_logo.value;
    }
    if (settings?.site_favicon?.value) {
      favicon = settings.site_favicon.value;
    }
    if (settings?.site_apple_touch_icon?.value) {
      appleTouchIcon = settings.site_apple_touch_icon.value;
    }
    if (settings?.site_keywords?.value) {
      siteKeywords = settings.site_keywords.value;
    }
    if (settings?.site_url?.value) {
      siteUrl = settings.site_url.value.replace(/\/+$/, '');
    }
  } catch (error) {
    // Do not retry. Log status/resetTime so ops can see the 429 without hiding it.
    console.error('Error fetching settings for metadata:', {
      status: error?.status,
      message: error?.message,
      resetTime: error?.resetTime,
    });
  }

  // 生成社交分享图片的绝对 URL
  const ogImageUrl = siteUrl && !siteLogo.startsWith('http') ? `${siteUrl}${siteLogo}` : siteLogo;

  // 基础 metadata
  const metadata = {
    title: {
      template: `%s | ${siteName}`,
      default: siteName
    },
    description: siteDescription,
    applicationName: siteName,
    appleWebApp: {
      title: siteName
    },
    icons: {
      icon: favicon,
      apple: appleTouchIcon
    },
    openGraph: {
      // Do not template og:title — pages set branded titles via withSiteTitle / absolute.
      // A `%s | site` template here double-appends when the page title already includes the site.
      title: siteName,
      description: siteDescription,
      siteName,
      type: 'website'
    },
    twitter: {
      card: 'summary',
      title: siteName,
      description: siteDescription
    }
  };

  // 有 keywords 时才添加
  if (siteKeywords) {
    metadata.keywords = siteKeywords.split(',').map(k => k.trim());
  }

  // 有 siteUrl 时设置 metadataBase / 默认 OG 图。
  // 不要在根 layout 写死 canonical '/' —— 子页面会继承并污染整站 SEO。
  // 各公开页自行通过 applyCanonical() 声明准确的 canonical + og:url。
  if (siteUrl) {
    metadata.metadataBase = new URL(siteUrl);
    metadata.openGraph.images = [{
      url: ogImageUrl,
      alt: siteName
    }];
    metadata.twitter.card = 'summary_large_image';
    metadata.twitter.images = [ogImageUrl];
  }
  return metadata;
}

// ============ 辅助函数 ============

/**
 * 获取站点基本信息（用于子页面 metadata）
 */
export async function getSiteInfo(pbnT = pbnRuntimeT) {
  let siteName = DEFAULT_SITE_NAME;
  let siteUrl = '';
  let siteLogo = DEFAULT_SITE_LOGO;
  let siteDescription = '';
  try {
    const settings = await getCachedSettings();
    if (settings?.site_name?.value) {
      siteName = settings.site_name.value;
    }
    if (settings?.site_url?.value) {
      siteUrl = settings.site_url.value.replace(/\/+$/, '');
    }
    if (settings?.site_logo?.value) {
      siteLogo = settings.site_logo.value;
    }
    if (settings?.site_description?.value) {
      siteDescription = settings.site_description.value;
    }
  } catch (error) {
    console.error('Error fetching site info:', {
      status: error?.status,
      message: error?.message,
      resetTime: error?.resetTime,
    });
  }
  return {
    siteName,
    siteUrl,
    siteLogo,
    siteDescription,
  };
}

/**
 * 生成主题初始化脚本
 * 用于在页面加载时立即恢复主题配置，避免闪烁
 */
export function generateThemeScript(pbnT = pbnRuntimeT) {
  const themeClasses = THEMES(pbnT).filter(t => t.class).map(t => t.class);
  const fontSizeClasses = FONT_SIZES(pbnT).map(f => f.class);
  return `
    (function() {
      try {
        const themeStyle = localStorage.getItem('${STORAGE_KEYS.THEME_STYLE}') || '${DEFAULT_THEME}';
        const fontSize = localStorage.getItem('${STORAGE_KEYS.FONT_SIZE}') || '${DEFAULT_FONT_SIZE}';
        const root = document.documentElement;

        const themes = ${JSON.stringify(themeClasses)};
        const fontSizes = ${JSON.stringify(fontSizeClasses)};

        themes.forEach(theme => root.classList.remove(theme));
        if (themeStyle && themeStyle !== 'default') {
          root.classList.add(themeStyle);
        }

        fontSizes.forEach(fs => root.classList.remove(fs));
        const fontSizeClass = 'font-scale-' + fontSize;
        if (fontSizes.includes(fontSizeClass)) {
          root.classList.add(fontSizeClass);
        }
      } catch (e) {}
    })();
  `;
}
