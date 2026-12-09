import { runtimeTranslate as pbnRuntimeT } from "@/i18n/translate";
import { fetchData, request } from '@/lib/server/api';

/**
 * 论坛模块服务端数据获取。
 *
 * 从 lib/server/topics.js 拆出（话题/分类/帖子/标签/统计 + 分类树组装）。
 * 复用底座的 fetchData（lib/server/api.js）：成功取数、失败兜底，限速 429 自动上抛。
 * 注：打赏相关（getRewardStats / getRewardEnabledStatus）属 rewards 扩展，已移至
 * '@/extensions/rewards/server'。
 */

/**
 * 服务端获取话题列表数据
 * @param {Object} params - 查询参数
 * @param {number} params.page - 页码
 * @param {number} params.limit - 每页数量
 * @param {string} params.sort - 排序方式
 * @param {string} params.categoryId - 分类ID
 * @param {string} params.tag - 标签
 * @param {string} params.status - 状态
 * @returns {Promise<Object>} 话题列表数据
 */
export async function getTopicsData(params = {}, pbnT = pbnRuntimeT) {
  const {
    page = 1,
    limit = 20,
    sort = 'latest',
    categoryId,
    tag,
    status
  } = params;
  const queryParams = new URLSearchParams({
    page: page.toString(),
    limit: limit.toString(),
    sort
  });
  if (categoryId) {
    queryParams.set('categoryId', categoryId);
  }
  if (tag) {
    queryParams.set('tag', tag);
  }
  if (status) {
    queryParams.set('status', status);
  }
  return fetchData(`/topics?${queryParams}`, {
    fallback: {
      items: [],
      total: 0,
      limit: 20
    }
  }, pbnT);
}

/**
 * 服务端获取所有分类
 * @param {Object} params - 查询参数
 * @param {boolean} params.isFeatured - 是否只获取精选分类
 * @param {string} params.search - 搜索关键词
 * @returns {Promise<Array>} 分类列表
 */
export async function getCategoriesData(params = {}, pbnT = pbnRuntimeT) {
  const {
    isFeatured,
    search
  } = params;
  const queryParams = new URLSearchParams();
  if (isFeatured !== undefined) {
    queryParams.set('isFeatured', isFeatured.toString());
  }
  if (search) {
    queryParams.set('search', search);
  }
  const queryString = queryParams.toString();
  const url = queryString ? `/categories?${queryString}` : '/categories';
  return fetchData(url, {
    fallback: []
  }, pbnT);
}

/**
 * 服务端根据slug获取分类
 * @param {string} slug - 分类slug
 * @returns {Promise<Object|null>} 分类数据
 */
export async function getCategoryBySlug(slug, pbnT = pbnRuntimeT) {
  // 404 → null；429/5xx 上抛，避免假 404
  let decoded = String(slug || '');
  try {
    if (/%[0-9A-Fa-f]{2}/.test(decoded)) decoded = decodeURIComponent(decoded);
  } catch {
    /* keep raw */
  }
  return request(`/categories/${encodeURIComponent(decoded)}`, undefined, pbnT);
}

/**
 * 服务端获取统计数据
 * @returns {Promise<Object>} 统计数据
 */
export async function getStatsData(pbnT = pbnRuntimeT) {
  // 成功但无数据时返回 null（沿用原行为）；失败兜底为零值统计对象
  return fetchData('/stats', {
    fallback: {
      totalTopics: 0,
      totalPosts: 0,
      totalUsers: 0,
      online: {
        total: 0
      }
    },
    select: data => data || null
  }, pbnT);
}

/**
 * 服务端获取热门标签
 * @param {Object} params - 查询参数
 * @param {number} params.limit - 数量
 * @returns {Promise<Array>} 标签列表
 */
export async function getTagsData(params = {}, pbnT = pbnRuntimeT) {
  const {
    limit = 20
  } = params;
  return fetchData(`/tags?limit=${limit}`, {
    fallback: [],
    select: data => data?.items || []
  }, pbnT);
}

/**
 * 服务端获取单个话题数据。
 *
 * 不使用 React.cache()：该函数经 request() 读取 cookies()，与 generateMetadata /
 * page 并行的其它 cache()+cookies() 调用组合时会卡住 App Router（/topic/* 524）。
 *
 * 也不走 fetchData 兜底：404 → null（真不存在）；5xx/网络错误向上抛，避免假 404。
 *
 * @param {number|string} id - 话题ID
 * @param {Function} [pbnT]
 * @returns {Promise<Object|null>}
 */
export async function getTopicData(id, pbnT = pbnRuntimeT) {
  return request(`/topics/${id}`, undefined, pbnT);
}

/**
 * 服务端获取话题回复数据
 * @param {number|string} topicId - 话题ID
 * @param {number} page - 页码
 * @param {number} limit - 每页数量
 * @returns {Promise<Object>} 回复列表数据
 */
export async function getPostsData(topicId, page = 1, limit = 20, pbnT = pbnRuntimeT) {
  const params = new URLSearchParams({
    topicId: topicId.toString(),
    page: page.toString(),
    limit: limit.toString()
  });
  return fetchData(`/posts?${params}`, {
    fallback: {
      items: [],
      total: 0
    }
  }, pbnT);
}

/**
 * 服务端获取单个标签数据
 * @param {string} slug - 标签slug
 * @returns {Promise<Object|null>} 标签数据
 */
export async function getTagData(slug, pbnT = pbnRuntimeT) {
  // 404 → null；429/5xx 上抛，避免假 404
  // Encode once so unicode slugs (đ) and pre-encoded params both resolve.
  let decoded = String(slug || '');
  try {
    if (/%[0-9A-Fa-f]{2}/.test(decoded)) decoded = decodeURIComponent(decoded);
  } catch {
    /* keep raw */
  }
  return request(`/tags/${encodeURIComponent(decoded)}`, undefined, pbnT);
}

/**
 * 将扁平分类列表组装为树形结构
 * @param {Array} data - 扁平分类列表
 * @returns {Array} 树形分类列表
 */
export function buildCategoryTree(data) {
  const categoryMap = new Map();
  const rootCategories = [];
  data.forEach(cat => {
    categoryMap.set(cat.id, {
      ...cat,
      subcategories: []
    });
  });
  data.forEach(cat => {
    const category = categoryMap.get(cat.id);
    if (cat.parentId) {
      const parent = categoryMap.get(cat.parentId);
      if (parent) {
        parent.subcategories.push(category);
      }
    } else {
      rootCategories.push(category);
    }
  });
  const sortByName = (a, b) => a.name.localeCompare(b.name);
  const sortCategories = cats => {
    cats.sort(sortByName);
    cats.forEach(cat => {
      if (cat.subcategories.length > 0) {
        sortCategories(cat.subcategories);
      }
    });
  };
  sortCategories(rootCategories);
  const calculateTotalStats = category => {
    let topics = category.topicCount || 0;
    let posts = category.postCount || 0;
    let views = category.viewCount || 0;
    if (category.subcategories.length > 0) {
      category.subcategories.forEach(sub => {
        const childStats = calculateTotalStats(sub);
        topics += childStats.topics;
        posts += childStats.posts;
        views += childStats.views;
      });
    }
    // 统一口径：totalTopics/totalPosts/totalViews 均为含子版块的递归聚合值
    category.totalTopics = topics;
    category.totalPosts = posts;
    category.totalViews = views;
    return {
      topics,
      posts,
      views
    };
  };
  rootCategories.forEach(calculateTotalStats);
  return rootCategories;
}

/**
 * 服务端获取分类树形数据（获取 + 组装）
 * @returns {Promise<Array>} 树形分类列表
 */
export async function getCategoriesTree(pbnT = pbnRuntimeT) {
  const data = await getCategoriesData(undefined, pbnT);
  return buildCategoryTree(data);
}
