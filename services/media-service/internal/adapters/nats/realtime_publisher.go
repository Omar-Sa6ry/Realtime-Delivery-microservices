package nats

import (
	"context"
	"fmt"
	"log/slog"

	"github.com/google/uuid"

	sharednats "github.com/Omar-Sa6ry/Realtime-Delivery-microservices/packages/go/nats"
	sharedws "github.com/Omar-Sa6ry/Realtime-Delivery-microservices/packages/go/websocket"
	"github.com/Omar-Sa6ry/Realtime-Delivery-microservices/services/media-service/internal/ports"
)

type RealtimePublisher struct {
	client *sharednats.NatsClient
	logger *slog.Logger
}

func NewRealtimePublisher(client *sharednats.NatsClient, logger *slog.Logger) *RealtimePublisher {
	return &RealtimePublisher{
		client: client,
		logger: logger.With("component", "realtime-publisher"),
	}
}

func messageTypeForSubject(subject string) (string, sharedws.MessagePriority) {
	switch subject {
	case sharednats.RealtimeMediaUploadProgress:
		return string(sharedws.ServerMessageMediaUploadProgress), sharedws.MessagePriorityNormal
	case sharednats.RealtimeMediaProcessingProgress:
		return string(sharedws.ServerMessageMediaProcessingProgress), sharedws.MessagePriorityNormal
	case sharednats.RealtimeMediaReady:
		return string(sharedws.ServerMessageMediaReady), sharedws.MessagePriorityNormal
	case sharednats.RealtimeMediaDeleted:
		return string(sharedws.ServerMessageMediaDeleted), sharedws.MessagePriorityNormal
	case sharednats.RealtimeMediaFailed:
		return string(sharedws.ServerMessageMediaFailed), sharedws.MessagePriorityCritical
	default:
		return subject, sharedws.MessagePriorityNormal
	}
}

func (p *RealtimePublisher) PublishProgress(ctx context.Context, subject string, payload interface{}) error {
	var msg interface{}
	switch v := payload.(type) {
	case *sharedws.RealtimeMessage, sharedws.RealtimeMessage:
		msg = v
	default:
		msgType, priority := messageTypeForSubject(subject)
		env, err := sharedws.NewRealtimeMessage(uuid.NewString(), msgType, priority, payload)
		if err != nil {
			return fmt.Errorf("marshal realtime payload: %w", err)
		}
		msg = env
	}

	if err := p.client.Publish(subject, msg); err != nil {
		p.logger.Error("NATS publish failed", "subject", subject, "error", err)
		return err
	}

	p.logger.Debug("Published realtime progress", "subject", subject)
	return nil
}

var _ ports.RealtimePublisher = (*RealtimePublisher)(nil)