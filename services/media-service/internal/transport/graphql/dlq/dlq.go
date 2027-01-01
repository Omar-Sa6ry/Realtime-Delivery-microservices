package dlq

import (
	"context"
	"fmt"
	"log/slog"
	"strings"
	"time"

	kafkaadapter "github.com/Omar-Sa6ry/Realtime-Delivery-microservices/services/media-service/internal/adapters/kafka"
	"github.com/Omar-Sa6ry/Realtime-Delivery-microservices/services/media-service/internal/ports"
	"github.com/google/uuid"
	kafkago "github.com/segmentio/kafka-go"
)

const (
	dlqReplayGroupID = "media-dlq-replay"
	dlqDialTimeout   = 5 * time.Second
)

type DLQManager struct {
	producer ports.EventPublisher
	logger   *slog.Logger
}

func NewDLQManager(producer ports.EventPublisher, logger *slog.Logger) *DLQManager {
	return &DLQManager{
		producer: producer,
		logger:   logger.With("component", "dlq-manager"),
	}
}

type DLQMessage = ports.DLQMessage

func ensureDLQSuffix(topic string) string {
	if !strings.HasSuffix(topic, ".dlq") {
		return topic + ".dlq"
	}
	return topic
}

func (m *DLQManager) isAllowedDLQTopic(dlqTopic string) bool {
	for _, allowed := range m.ListDLQTopics() {
		if dlqTopic == allowed {
			return true
		}
	}
	return false
}

func (m *DLQManager) ListDLQTopics() []string {
	return []string{
		kafkaadapter.TopicUploadCompleted + ".dlq",
		kafkaadapter.TopicScanCompleted + ".dlq",
		kafkaadapter.TopicScanStarted + ".dlq",
		kafkaadapter.TopicScanFailed + ".dlq",
		kafkaadapter.TopicProcessingStarted + ".dlq",
		kafkaadapter.TopicProcessingCompleted + ".dlq",
		kafkaadapter.TopicProcessingFailed + ".dlq",
		kafkaadapter.TopicMediaReady + ".dlq",
		kafkaadapter.TopicDeleteRequested + ".dlq",
		kafkaadapter.TopicMediaDeleted + ".dlq",
		kafkaadapter.TopicDeleteFailed + ".dlq",
	}
}

func (m *DLQManager) ReplayDLQMessage(ctx context.Context, topic string, msg DLQMessage) error {
	// Remove .dlq suffix to get original topic
	originalTopic := strings.TrimSuffix(topic, ".dlq")

	// Extract trace ID from headers
	traceID := ""
	if msg.Headers != nil {
		traceID = msg.Headers["x-trace-id"]
	}
	if traceID == "" {
		traceID = uuid.NewString()
	}

	// Publish back to original topic
	err := m.producer.Publish(ctx, originalTopic, msg.Key, msg.Value, traceID)
	if err != nil {
		m.logger.Error("Failed to replay DLQ message", "topic", originalTopic, "error", err)
		return fmt.Errorf("replay to %s: %w", originalTopic, err)
	}

	m.logger.Info("Replayed DLQ message", "originalTopic", originalTopic, "dlqTopic", topic, "key", msg.Key)
	return nil
}

func partitionWatermarks(ctx context.Context, brokers []string, topic string) (map[int]struct{ first, last int64 }, error) {
	if len(brokers) == 0 {
		return nil, fmt.Errorf("no kafka brokers configured")
	}
	dialCtx, cancel := context.WithTimeout(ctx, dlqDialTimeout)
	defer cancel()

	dialer := &kafkago.Dialer{Timeout: dlqDialTimeout}
	partitions, err := dialer.LookupPartitions(dialCtx, "tcp", brokers[0], topic)
	if err != nil {
		return nil, err
	}

	watermarks := make(map[int]struct{ first, last int64 }, len(partitions))
	for _, p := range partitions {
		pCtx, pCancel := context.WithTimeout(ctx, dlqDialTimeout)
		conn, err := dialer.DialPartition(pCtx, "tcp", brokers[0], p)
		if err != nil {
			pCancel()
			return nil, err
		}
		first, last, err := conn.ReadOffsets()
		_ = conn.Close()
		pCancel()
		if err != nil {
			return nil, err
		}
		watermarks[p.ID] = struct{ first, last int64 }{first: first, last: last}
	}
	return watermarks, nil
}

func (m *DLQManager) ReplayAllDLQMessages(ctx context.Context, brokers []string, topic string, maxMessages int) (int, error) {
	dlqTopic := ensureDLQSuffix(topic)
	if !m.isAllowedDLQTopic(dlqTopic) {
		return 0, fmt.Errorf("topic %q is not an allowed media DLQ topic", topic)
	}
	if maxMessages <= 0 {
		return 0, nil
	}

	watermarks, err := partitionWatermarks(ctx, brokers, dlqTopic)
	if err != nil {
		m.logger.Warn("Failed to inspect DLQ partitions", "dlqTopic", dlqTopic, "error", err)
		return 0, nil
	}

	var available int64
	highWatermarks := make(map[int]int64, len(watermarks))
	for partID, wm := range watermarks {
		if wm.last > wm.first {
			available += wm.last - wm.first
			highWatermarks[partID] = wm.last
		}
	}
	if available == 0 {
		m.logger.Info("DLQ replay completed (empty topic)", "dlqTopic", dlqTopic, "replayed", 0)
		return 0, nil
	}

	target := int64(maxMessages)
	if available < target {
		target = available
	}

	reader := kafkago.NewReader(kafkago.ReaderConfig{
		Brokers:     brokers,
		Topic:       dlqTopic,
		GroupID:     dlqReplayGroupID,
		MinBytes:    1,
		MaxBytes:    10e6,
		StartOffset: kafkago.FirstOffset,
	})
	defer reader.Close()

	replayed := 0
	var seen int64
	for seen < target {
		readCtx, cancel := context.WithTimeout(ctx, dlqDialTimeout)
		msg, err := reader.FetchMessage(readCtx)
		cancel()
		if err != nil {
			if err == context.Canceled || err == context.DeadlineExceeded {
				break
			}
			m.logger.Error("Failed to read DLQ message", "dlqTopic", dlqTopic, "error", err)
			break
		}

		// Stop reading past the watermark snapshot so we never hang waiting for new messages.
		if hw, ok := highWatermarks[msg.Partition]; ok && msg.Offset >= hw {
			delete(highWatermarks, msg.Partition)
			if len(highWatermarks) == 0 {
				break
			}
			continue
		}
		seen++

		dlqMsg := DLQMessage{
			ID:        uuid.NewString(),
			Topic:     dlqTopic,
			Partition: msg.Partition,
			Offset:    msg.Offset,
			Key:       string(msg.Key),
			Value:     msg.Value,
			Headers:   make(map[string]string),
		}
		for _, h := range msg.Headers {
			dlqMsg.Headers[h.Key] = string(h.Value)
		}

		if err := m.ReplayDLQMessage(ctx, dlqTopic, dlqMsg); err != nil {
			m.logger.Error("Failed to replay message", "offset", msg.Offset, "error", err)
			continue
		}

		if err := reader.CommitMessages(ctx, msg); err != nil {
			m.logger.Warn("Failed to commit DLQ offset", "offset", msg.Offset, "error", err)
		}
		replayed++

		if hw, ok := highWatermarks[msg.Partition]; ok && msg.Offset+1 >= hw {
			delete(highWatermarks, msg.Partition)
			if len(highWatermarks) == 0 {
				break
			}
		}
	}

	m.logger.Info("DLQ replay completed", "dlqTopic", dlqTopic, "replayed", replayed)
	return replayed, nil
}

func (m *DLQManager) GetDLQStats(ctx context.Context, brokers []string, topics []string) (map[string]int, error) {
	stats := make(map[string]int, len(topics))

	for _, topic := range topics {
		dlqTopic := ensureDLQSuffix(topic)
		if !m.isAllowedDLQTopic(dlqTopic) {
			return nil, fmt.Errorf("topic %q is not an allowed media DLQ topic", topic)
		}
		watermarks, err := partitionWatermarks(ctx, brokers, dlqTopic)
		if err != nil {
			m.logger.Warn("Failed to read DLQ watermarks", "dlqTopic", dlqTopic, "error", err)
			stats[dlqTopic] = 0
			continue
		}
		total := 0
		for _, wm := range watermarks {
			if wm.last > wm.first {
				total += int(wm.last - wm.first)
			}
		}
		stats[dlqTopic] = total
	}

	return stats, nil
}

var _ ports.DLQManager = (*DLQManager)(nil)
