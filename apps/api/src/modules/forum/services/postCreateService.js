/**
 * Shared post/comment creation domain logic used by:
 * - POST /api/posts (interactive JWT users)
 * - POST /api/agent/comments (Agent API on behalf of Managed Member)
 *
 * Callers must already authenticate and (when applicable) run content policy.
 */
import { eq, sql, desc, and, inArray, ne, or } from 'drizzle-orm';
import db from '#core/db/index.js';
import { posts, topics, subscriptions } from '#modules/forum/db/schema.js';
import { blockedUsers } from '#core/db/schema.js';
import { DEFAULT_CURRENCY_CODE } from '#core/extensions/ledger/constants.js';
import { getPassiveEffects } from '#core/extensions/badges/services/badgeService.js';

async function isBlocked(userId1, userId2) {
  if (!userId1 || !userId2) return false;

  const [blockRelation] = await db
    .select()
    .from(blockedUsers)
    .where(
      or(
        and(
          eq(blockedUsers.userId, userId1),
          eq(blockedUsers.blockedUserId, userId2),
        ),
        and(
          eq(blockedUsers.userId, userId2),
          eq(blockedUsers.blockedUserId, userId1),
        ),
      ),
    )
    .limit(1);

  return !!blockRelation;
}

function makeError(message, statusCode, code) {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.code = code;
  err.body = { error: message, code };
  return err;
}

/**
 * Create a reply/comment on a topic.
 * @param {import('fastify').FastifyInstance} fastify
 * @param {object} request - must have request.user and optional request.policyDecision
 * @param {{ topicId: number, content: string, replyToPostId?: number }} input
 */
export async function createPost(fastify, request, input) {
  const { topicId, content, replyToPostId } = input;

  const [topic] = await db.select().from(topics).where(eq(topics.id, topicId)).limit(1);

  if (!topic || topic.isDeleted) {
    throw makeError('话题不存在', 404, 'TOPIC_NOT_FOUND');
  }

  if (!await fastify.permission.can(request, 'topic.read', { categoryId: topic.categoryId })) {
    throw makeError('话题不存在', 404, 'TOPIC_NOT_FOUND');
  }

  await fastify.permission.check(request, 'post.create');

  if (topic.isClosed) {
    throw makeError('话题已关闭，无法回复', 403, 'TOPIC_CLOSED');
  }

  if (topic.approvalStatus === 'pending') {
    throw makeError('话题正在审核中，暂时无法回复', 403, 'TOPIC_PENDING');
  }

  if (topic.approvalStatus === 'rejected') {
    throw makeError('话题已被拒绝，无法回复', 403, 'TOPIC_REJECTED');
  }

  const [{ maxPostNumber }] = await db
    .select({ maxPostNumber: sql`COALESCE(MAX(${posts.postNumber}), 0)` })
    .from(posts)
    .where(eq(posts.topicId, topicId));

  const postNumber = Number(maxPostNumber) + 1;

  let replyFeePlan = null;
  if (postNumber > 1 && !request.user?.isAi && request.policyDecision?.action !== 'REVIEW' && fastify.activityRewards) {
    try {
      const { compareCreditAmount, creditFromDb } = await import('#core/extensions/ledger/utils/money.js');
      replyFeePlan = await fastify.activityRewards.peekFeeCredit('post_reply_amount');
      const creditStr = replyFeePlan.credit == null ? '0' : String(replyFeePlan.credit);
      if (replyFeePlan.enabled && creditStr !== '0') {
        const effects = await getPassiveEffects(request.user.id);
        let finalCost = creditStr;
        if (effects.replyCostReductionPercent && !creditStr.includes('.')) {
          const n = Number(creditStr);
          const discount = Math.floor(n * (effects.replyCostReductionPercent / 100));
          finalCost = String(Math.max(0, n - discount));
        }
        replyFeePlan.finalCost = finalCost;
        if (finalCost !== '0' && fastify.ledger) {
          const account = await fastify.ledger.getAccount(request.user.id, DEFAULT_CURRENCY_CODE);
          if (compareCreditAmount(creditFromDb(account.balance), finalCost) < 0) {
            const currencyName = await fastify.ledger.getCurrencyName(DEFAULT_CURRENCY_CODE).catch(() => DEFAULT_CURRENCY_CODE);
            throw makeError(
              `Insufficient ${currencyName}. Replying costs ${finalCost} ${currencyName}`,
              400,
              'INSUFFICIENT_FUNDS',
            );
          }
        }
      }
    } catch (error) {
      if (error.statusCode) throw error;
      fastify.log.error(error, '[activity] reply fee pre-check failed');
    }
  }

  const [newPost] = await db.insert(posts).values({
    topicId,
    userId: request.user.id,
    content,
    rawContent: content,
    approvalStatus: request.policyDecision?.action === 'REVIEW' ? 'pending' : 'approved',
    postNumber,
    replyToPostId,
  }).returning();

  if (replyFeePlan?.enabled && replyFeePlan.finalCost && replyFeePlan.finalCost !== '0' && fastify.ledger) {
    try {
      await fastify.ledger.deduct({
        userId: request.user.id,
        currencyCode: DEFAULT_CURRENCY_CODE,
        amount: replyFeePlan.finalCost,
        type: 'post_reply',
        referenceType: 'post',
        referenceId: String(newPost.id),
        description: `Reply fee for post #${newPost.id}`,
        metadata: {
          engine: 'activity-rules-v1',
          ruleKey: 'post_reply_amount',
          topicId,
          postId: newPost.id,
          originalCost: replyFeePlan.credit,
          finalCost: replyFeePlan.finalCost,
          valueVnd: replyFeePlan.vnd,
          creditVnd: replyFeePlan.rate,
        },
      });
    } catch (error) {
      fastify.log.error(error, '[activity] reply fee deduct failed');
    }
  }

  await db.update(topics).set({
    postCount: sql`${topics.postCount} + 1`,
    lastPostAt: new Date(),
    lastPostUserId: request.user.id,
    updatedAt: sql`${topics.updatedAt}`,
  }).where(eq(topics.id, topicId));

  if (request.policyDecision?.action !== 'REVIEW' && topic.userId !== request.user.id) {
    const blocked = await isBlocked(request.user.id, topic.userId);
    if (!blocked) {
      await fastify.notification.send({
        userId: topic.userId,
        type: 'reply',
        triggeredByUserId: request.user.id,
        topicId,
        postId: newPost.id,
        message: `${request.user.username} 回复了你的话题`,
      });
    }
  }

  if (replyToPostId) {
    const [replyToPost] = await db.select().from(posts).where(eq(posts.id, replyToPostId)).limit(1);
    if (replyToPost && replyToPost.userId !== request.user.id && replyToPost.userId !== topic.userId) {
      const blocked = await isBlocked(request.user.id, replyToPost.userId);
      if (!blocked) {
        await fastify.notification.send({
          userId: replyToPost.userId,
          type: 'reply',
          triggeredByUserId: request.user.id,
          topicId,
          postId: newPost.id,
          message: `${request.user.username} 回复了你`,
        });
      }
    }
  }

  const subscribers = await db
    .select({ userId: subscriptions.userId })
    .from(subscriptions)
    .where(
      and(
        eq(subscriptions.topicId, topicId),
        ne(subscriptions.userId, request.user.id),
        ne(subscriptions.userId, topic.userId),
      ),
    );

  if (subscribers.length > 0) {
    const subscriberIds = subscribers.map((s) => s.userId);
    const blockedSubscriberIds = new Set();

    if (subscriberIds.length > 0) {
      const blocks = await db
        .select()
        .from(blockedUsers)
        .where(
          or(
            and(
              eq(blockedUsers.userId, request.user.id),
              inArray(blockedUsers.blockedUserId, subscriberIds),
            ),
            and(
              inArray(blockedUsers.userId, subscriberIds),
              eq(blockedUsers.blockedUserId, request.user.id),
            ),
          ),
        );

      blocks.forEach((block) => {
        if (block.userId === request.user.id) {
          blockedSubscriberIds.add(block.blockedUserId);
        } else {
          blockedSubscriberIds.add(block.userId);
        }
      });
    }

    const validSubscribers = subscribers.filter((sub) => !blockedSubscriberIds.has(sub.userId));

    if (request.policyDecision?.action !== 'REVIEW' && validSubscribers.length > 0) {
      const notificationList = validSubscribers.map((sub) => ({
        userId: sub.userId,
        type: 'topic_reply',
        triggeredByUserId: request.user.id,
        topicId,
        postId: newPost.id,
        message: `${request.user.username} 在 "${topic.title}" 中回复了`,
      }));

      await fastify.notification.sendBatch(notificationList);
    }
  }

  const moderation = await fastify.moderation.submit({
    forceReview: request.policyDecision?.action === 'REVIEW',
    targetType: 'post',
    targetId: newPost.id,
    submittedBy: request.user.id,
    snapshot: {
      preview: content ? content.slice(0, 200) : null,
      topicId: newPost.topicId,
      topicTitle: topic.title,
    },
  });
  newPost.approvalStatus = moderation.status;

  const requiresApproval = moderation.status === 'pending';
  const message = requiresApproval
    ? '您的回复已提交，等待审核后将公开显示'
    : '回复发布成功';

  return {
    post: newPost,
    message,
    requiresApproval,
  };
}
