import type { NotificationLogDto } from '@flowledger/contracts';
import type { notificationLogs } from '@flowledger/database';

/** `notification_logs.provider` of reminders the shopkeeper sends from their own phone. */
export const SENT_BY_SHOP = 'shop';

export function toNotificationDto(n: typeof notificationLogs.$inferSelect, customerName: string | null): NotificationLogDto {
  return {
    id: n.id,
    channel: n.channel,
    templateKey: n.templateKey,
    status: n.status,
    ruleKey: n.ruleKey,
    customerId: n.customerId,
    customerName,
    recipientMasked: n.recipientMasked,
    sentByShop: n.provider === SENT_BY_SHOP,
    attempts: n.attempts,
    deliveredAt: n.deliveredAt?.toISOString() ?? null,
    body: n.body,
    error: n.error,
    createdAt: n.createdAt.toISOString(),
    sentAt: n.sentAt?.toISOString() ?? null,
  };
}
