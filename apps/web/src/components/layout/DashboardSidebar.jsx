'use client';

import { usePbnTranslations } from "@/i18n/useTranslations";
import { useState, useMemo } from 'react';
import Link from '@/components/common/Link';
import { usePathname } from 'next/navigation';
import { LayoutDashboard, FolderTree, Users, Tag, Smile, Flag, Settings, Shield, MessageSquare, MessagesSquare, Coins, Store, ChevronDown, ChevronRight, FileText, UserCog, ShieldAlert, Gift, Medal, Megaphone, Files, FileCode, History, Cable, Network, Bot } from 'lucide-react';
import { cn } from '@/lib/utils';
import { usePermission } from '@/hooks/usePermission';
export default function DashboardSidebar() {
  const pbnT = usePbnTranslations();
  const pathname = usePathname();
  const {
    hasPermission
  } = usePermission();
  const [openMenus, setOpenMenus] = useState({
    'content': true,
    'assets': true,
    'users': true,
    'security': true,
    'extensions': true
  });
  const toggleMenu = key => {
    setOpenMenus(prev => ({
      ...prev,
      [key]: !prev[key]
    }));
  };
  const navItems = [
  {href: '/dashboard/ops-connection', icon: Cable, label: pbnT('opsConnection'), permission: 'dashboard.extensions'},
  {href: '/dashboard/forum-network', icon: Network, label: pbnT('fnTitle'), permission: 'dashboard.extensions'},
  // 概览 - 独立项
  {
    href: '/dashboard',
    icon: LayoutDashboard,
    label: pbnT("m1498"),
    exact: true,
    permission: 'dashboard.access'
  },
  // 内容管理（讨论内容及其组织）
  {
    key: 'content',
    label: pbnT("m1499"),
    icon: FileText,
    children: [{
      href: '/dashboard/topics',
      icon: MessageSquare,
      label: pbnT("m834"),
      permission: 'dashboard.topics'
    }, {
      href: '/dashboard/posts',
      icon: MessagesSquare,
      label: pbnT("m439"),
      permission: 'dashboard.posts'
    }, {
      href: '/dashboard/categories',
      icon: FolderTree,
      label: pbnT("m236"),
      permission: 'dashboard.categories'
    }, {
      href: '/dashboard/tags',
      icon: Tag,
      label: pbnT("m826"),
      permission: 'dashboard.tags'
    }]
  },
  // 页面与素材（站点静态页与媒体素材）
  {
    key: 'assets',
    label: pbnT("m1500"),
    icon: Files,
    children: [{
      href: '/dashboard/files',
      icon: Files,
      label: pbnT("m258"),
      permission: 'dashboard.files'
    }, {
      href: '/dashboard/pages',
      icon: FileCode,
      label: pbnT("m413"),
      permission: 'dashboard.pages'
    }, {
      href: '/dashboard/emojis',
      icon: Smile,
      label: pbnT("m1501"),
      permission: 'dashboard.emojis'
    }]
  },
  // 用户管理
  {
    key: 'users',
    label: pbnT("m908"),
    icon: UserCog,
    children: [{
      href: '/dashboard/users',
      icon: Users,
      label: pbnT("m908"),
      permission: 'dashboard.users'
    }, {
      href: '/dashboard/agents',
      icon: Bot,
      label: 'AI Agents',
      permission: 'dashboard.users'
    }, {
      href: '/dashboard/roles',
      icon: Shield,
      label: pbnT("m549"),
      permission: 'dashboard.roles'
    }, {
      href: '/dashboard/invitations',
      icon: Gift,
      label: pbnT("m295"),
      permission: 'dashboard.invitations'
    }]
  },
  // 安全审核
  {
    key: 'security',
    label: pbnT("m1502"),
    icon: ShieldAlert,
    children: [{
      href: '/dashboard/reports',
      icon: Flag,
      label: pbnT("m466"),
      permission: 'dashboard.reports'
    }, {
      href: '/dashboard/moderation',
      icon: Shield,
      label: pbnT("m180"),
      permission: 'dashboard.moderation'
    }, {
      href: '/dashboard/policy',
      icon: Shield,
      label: pbnT('policyTitle'),
      permission: 'dashboard.moderation'
    }, {
      href: '/dashboard/oplogs',
      icon: History,
      label: pbnT("m387"),
      permission: 'dashboard.moderation'
    }]
  },
  // 扩展功能
  {
    key: 'extensions',
    label: pbnT("m1503"),
    icon: Store,
    children: [{
      href: '/dashboard/ledger',
      icon: Coins,
      label: pbnT("m1504"),
      // Former /dashboard/seo used dashboard.shop; keep both so commercial admins still reach the merged page.
      permissions: ['dashboard.extensions', 'dashboard.shop']
    }, {
      href: '/dashboard/badges',
      icon: Medal,
      label: pbnT("m1506"),
      permission: 'dashboard.extensions'
    }]
  },
  // 运营管理 - 广告
  {
    href: '/dashboard/ads',
    icon: Megaphone,
    label: pbnT("m1507"),
    permission: 'dashboard.ads'
  },
  // 系统配置 - 独立项
  {
    href: '/dashboard/settings',
    icon: Settings,
    label: pbnT("m1508"),
    permission: 'dashboard.settings'
  }];

  const allowed = entry => {
    if (Array.isArray(entry.permissions) && entry.permissions.length) {
      return entry.permissions.some(p => hasPermission(p));
    }
    return !entry.permission || hasPermission(entry.permission);
  };

  // 根据权限过滤菜单项
  const filteredNavItems = useMemo(() => {
    return navItems.map(item => {
      // 有子菜单的项
      if (item.children) {
        const filteredChildren = item.children.filter(allowed);
        // 如果没有可见的子菜单，隐藏整个分组
        return filteredChildren.length > 0 ? {
          ...item,
          children: filteredChildren
        } : null;
      }
      // 独立菜单项
      return allowed(item) ? item : null;
    }).filter(Boolean);
  }, [hasPermission]);
  const isActive = (href, exact = false) => {
    if (exact) {
      return pathname === href;
    }
    return pathname.startsWith(href);
  };
  const renderMenuItem = (item, isTopLevel = false) => {
    const Icon = item.icon;

    // 处理有子菜单的项
    if (item.children) {
      const isOpen = openMenus[item.key];
      return <div key={item.key} className="mb-4">
          <button onClick={() => toggleMenu(item.key)} className="w-full flex items-center justify-between px-3 py-1.5 text-[11px] font-medium uppercase tracking-widest text-muted-foreground/50 hover:text-muted-foreground/70 transition-colors">
            <span>{item.label}</span>
            {isOpen ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
          </button>

          {isOpen && <div className="mt-1 space-y-0.5">
              {item.children.map(child => renderMenuItem(child))}
            </div>}
        </div>;
    }

    // 处理普通菜单项
    const active = isActive(item.href, item.exact);

    // 顶级独立菜单项（如概览、系统配置）
    if (isTopLevel) {
      return <div key={item.href} className="mb-4">
          <Link href={item.href} className={cn("group flex items-center gap-2.5 mx-2 px-3 py-2 text-sm rounded-md transition-colors duration-200", active ? "text-primary font-medium bg-primary/10" : "text-foreground/80 hover:text-foreground hover:bg-muted/50")}>
            <Icon className={cn("h-4 w-4 transition-colors", active ? "text-primary" : "text-muted-foreground group-hover:text-foreground")} />
            <span>{item.label}</span>
          </Link>
        </div>;
    }

    // 子菜单项
    return <Link key={item.href} href={item.href} className={cn("group flex items-center gap-2.5 mx-2 px-3 py-2 text-sm rounded-md transition-colors duration-200", active ? "text-primary font-medium bg-primary/10" : "text-foreground/80 hover:text-foreground hover:bg-muted/50")}>
        <Icon className={cn("h-4 w-4 transition-colors", active ? "text-primary" : "text-muted-foreground group-hover:text-foreground")} />
        <span>{item.label}</span>
      </Link>;
  };
  return <div className='space-y-3'>
      <div className="p-4 bg-muted rounded-lg">
        <h1 className="text-lg text-center font-semibold text-muted-foreground">{pbnT("m350")}</h1>
      </div>
      <nav className="py-3">
        {filteredNavItems.map(item => renderMenuItem(item, !item.children))}
      </nav>
    </div>;
}
