import { Controller, Logger } from '@nestjs/common';
import { GrpcMethod } from '@nestjs/microservices';
import { NotificationService } from '../notification/notification.service';
import { NotificationPriority, NotificationType } from '@delivery-micro/shard';

export interface SendNotificationRequest {
  userId: string;
  type: string;
  title: string;
  body: string;
  data: string; // JSON
  priority: string;
}

@Controller()
export class GrpcController {
  private readonly logger = new Logger(GrpcController.name);

  constructor(private readonly notificationService: NotificationService) {}

  @GrpcMethod('NotificationService', 'SendNotification')
  async sendNotification(data: SendNotificationRequest) {
    let parsedData: Record<string, unknown> = {};
    if (data.data) {
      try {
        parsedData = JSON.parse(data.data) as Record<string, unknown>;
      } catch (err) {
        this.logger.warn(
          `Failed to parse notification gRPC data JSON for user ${data.userId}: ${(err as Error).message}`,
        );
      }
    }

    try {
      const notificationId = await this.notificationService.createAndDispatch({
        userId: data.userId,
        type: data.type as NotificationType,
        title: data.title,
        body: data.body,
        data: parsedData,
        priority: data.priority as NotificationPriority,
      });

      return {
        notificationId,
        success: !!notificationId,
      };
    } catch (err) {
      this.logger.error(
        `gRPC SendNotification failed for user ${data.userId}: ${(err as Error).message}`,
      );
      return {
        notificationId: null,
        success: false,
      };
    }
  }
}
