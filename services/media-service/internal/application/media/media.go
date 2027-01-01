package media

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"
	sharedlogging "github.com/Omar-Sa6ry/Realtime-Delivery-microservices/packages/go/logging"
	"github.com/Omar-Sa6ry/Realtime-Delivery-microservices/services/media-service/internal/adapters/kafka"
	"github.com/Omar-Sa6ry/Realtime-Delivery-microservices/services/media-service/internal/domain"
	"github.com/Omar-Sa6ry/Realtime-Delivery-microservices/services/media-service/internal/ports"
)

type GetMediaUseCase struct {
	mediaRepo   ports.MediaRepository
	versionRepo ports.VersionRepository
}

func NewGetMediaUseCase(mediaRepo ports.MediaRepository, versionRepo ports.VersionRepository) *GetMediaUseCase {
	return &GetMediaUseCase{mediaRepo: mediaRepo, versionRepo: versionRepo}
}

type MediaOutput struct {
	Media    *domain.Media
	Versions []*domain.MediaVersion
}
func (uc *GetMediaUseCase) GetByID(ctx context.Context, mediaID string) (*domain.Media, error) {
	return uc.mediaRepo.GetByID(ctx, mediaID)
}

func (uc *GetMediaUseCase) ExecuteForMedia(ctx context.Context, m *domain.Media) (*MediaOutput, error) {
	versions, err := uc.versionRepo.ListByMedia(ctx, m.MediaID)
	if err != nil {
		versions = []*domain.MediaVersion{} // non-fatal — return empty versions
	}
	return &MediaOutput{Media: m, Versions: versions}, nil
}

func (uc *GetMediaUseCase) Execute(ctx context.Context, userID, mediaID string) (*MediaOutput, error) {
	m, err := uc.mediaRepo.GetByID(ctx, mediaID)
	if err != nil {
		return nil, err
	}
	if m.OwnerID != userID {
		return nil, domain.ErrUnauthorized
	}

	return uc.ExecuteForMedia(ctx, m)
}

type ListMediaInput struct {
	OwnerID      string
	Limit        int
	Cursor       string
	StatusFilter string
}

type ListMediaUseCase struct {
	mediaRepo ports.MediaRepository
}

func NewListMediaUseCase(mediaRepo ports.MediaRepository) *ListMediaUseCase {
	return &ListMediaUseCase{mediaRepo: mediaRepo}
}

func (uc *ListMediaUseCase) Execute(ctx context.Context, in ListMediaInput) ([]*domain.Media, string, error) {
	limit := in.Limit
	if limit <= 0 || limit > 100 {
		limit = 20
	}
	items, nextCursor, err := uc.mediaRepo.ListByOwner(ctx, in.OwnerID, limit, in.Cursor)
	if err != nil {
		return nil, "", err
	}
	if filter := strings.TrimSpace(in.StatusFilter); filter != "" {
		filtered := make([]*domain.Media, 0, len(items))
		for _, m := range items {
			if m != nil && strings.EqualFold(string(m.Status), filter) {
				filtered = append(filtered, m)
			}
		}
		items = filtered
	}
	return items, nextCursor, nil
}

type DeleteMediaUseCase struct {
	mediaRepo  ports.MediaRepository
	outboxRepo ports.OutboxRepository
	quotaRepo  ports.QuotaRepository
	cache      ports.Cache
}

func NewDeleteMediaUseCase(
	mediaRepo ports.MediaRepository,
	outboxRepo ports.OutboxRepository,
	quotaRepo ports.QuotaRepository,
	cache ports.Cache,
) *DeleteMediaUseCase {
	return &DeleteMediaUseCase{
		mediaRepo:  mediaRepo,
		outboxRepo: outboxRepo,
		quotaRepo:  quotaRepo,
		cache:      cache,
	}
}

func (uc *DeleteMediaUseCase) ExecuteWithAdmin(ctx context.Context, userID, mediaID, idempotencyKey string, isAdmin bool) error {
	logger := sharedlogging.FromContext(ctx)

	// 1. Fetch and authorise
	m, err := uc.mediaRepo.GetByID(ctx, mediaID)
	if err != nil {
		return err
	}
	if !isAdmin && m.OwnerID != userID {
		return domain.ErrUnauthorized
	}

	// 2. Idempotency — honor caller's key (fallback to "delete:" + mediaID when empty),
	// and roll back the reservation if the transition fails.
	idemKey := idempotencyKey
	if idemKey == "" {
		idemKey = "delete:" + mediaID
	}
	idemReserved := false
	idemCommitted := false
	idem, idemErr := uc.cache.CheckAndStoreIdempotency(ctx, userID, idemKey, nil, 24*time.Hour)
	if idemErr == nil && idem != nil {
		if idem.Exists {
			return nil // already accepted
		}
		idemReserved = true
		defer func() {
			if idemReserved && !idemCommitted {
				_ = uc.cache.DeleteKey(ctx, fmt.Sprintf("idempotency:%s:%s", userID, idemKey))
			}
		}()
	}

	// 3. Transition to DELETING (state machine validates the transition)
	if !m.CanTransitionTo(domain.MediaStatusDeleting) {
		return fmt.Errorf("%w: cannot delete media in state %q", domain.ErrInvalidStateTransition, m.Status)
	}
	if err := uc.mediaRepo.UpdateStatus(ctx, mediaID, m.Status, domain.MediaStatusDeleting); err != nil {
		return fmt.Errorf("transition to DELETING: %w", err)
	}

	// 4. Create outbox event for the delete worker
	eventPayload, _ := kafka.MarshalEnvelope(
		uuid.NewString(), kafka.TopicDeleteRequested, sharedlogging.GetTraceID(ctx),
		map[string]interface{}{
			"mediaId":   mediaID,
			"userId":    userID,
			"objectKey": m.ObjectKey,
		},
	)
	outboxEvent := &domain.OutboxEvent{
		EventID:     uuid.NewString(),
		AggregateID: mediaID,
		EventType:   kafka.TopicDeleteRequested,
		Payload:     eventPayload,
		Status:      domain.OutboxStatusPending,
		TraceID:     sharedlogging.GetTraceID(ctx),
		CreatedAt:   time.Now().UTC(),
		TTL:         time.Now().Add(30 * 24 * time.Hour).Unix(),
	}
	if err := uc.outboxRepo.Create(ctx, outboxEvent); err != nil {
		logger.Error("Failed to create delete outbox event", "mediaId", mediaID, "error", err)
	}

	idemCommitted = true
	logger.Info("Media deletion accepted", "mediaId", mediaID, "userId", userID)
	return nil
}

func (uc *DeleteMediaUseCase) Execute(ctx context.Context, userID, mediaID, idempotencyKey string) error {
	return uc.ExecuteWithAdmin(ctx, userID, mediaID, idempotencyKey, false)
}
