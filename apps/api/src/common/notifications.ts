import type { NotificationLogDto } from '@flowledger/contracts';
import type { notificationLogs } from '@flowledger/database';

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
    attempts: n.attempts,
    deliveredAt: n.deliveredAt?.toISOString() ?? null,
    body: n.body,
    error: n.error,
    createdAt: n.createdAt.toISOString(),
    sentAt: n.sentAt?.toISOString() ?? null,
  };
}
