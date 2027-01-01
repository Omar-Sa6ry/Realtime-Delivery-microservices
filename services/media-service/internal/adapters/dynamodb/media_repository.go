package dynamodb

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/feature/dynamodb/attributevalue"
	"github.com/aws/aws-sdk-go-v2/service/dynamodb"
	"github.com/aws/aws-sdk-go-v2/service/dynamodb/types"
	"github.com/Omar-Sa6ry/Realtime-Delivery-microservices/services/media-service/internal/domain"
)

type mediaItem struct {
	PK          string `dynamodbav:"PK"`
	SK          string `dynamodbav:"SK"`
	GSI1PK      string `dynamodbav:"GSI1_PK"`
	GSI1SK      string `dynamodbav:"GSI1_SK"`
	GSI2PK      string `dynamodbav:"GSI2_PK"`
	GSI2SK      string `dynamodbav:"GSI2_SK"`
	MediaID     string `dynamodbav:"MediaID"`
	OwnerID     string `dynamodbav:"OwnerID"`
	DeliveryID  string `dynamodbav:"DeliveryID,omitempty"`
	FileName    string `dynamodbav:"FileName"`
	ContentType string `dynamodbav:"ContentType"`
	MediaType   string `dynamodbav:"MediaType"`
	Size        int64  `dynamodbav:"Size"`
	Checksum    string `dynamodbav:"Checksum,omitempty"`
	ObjectKey   string `dynamodbav:"ObjectKey"`
	Status      string `dynamodbav:"Status"`
	CreatedAt   string `dynamodbav:"CreatedAt"`
	UpdatedAt   string `dynamodbav:"UpdatedAt"`
}

type MediaRepository struct {
	client    *dynamodb.Client
	tableName string
}

func NewMediaRepository(client *dynamodb.Client, tableName string) *MediaRepository {
	return &MediaRepository{client: client, tableName: tableName}
}

func mediaPK(mediaID string) string  { return "MEDIA#" + mediaID }
func mediaSK() string                { return "MEDIA" }
func ownerGSI1PK(ownerID string) string { return "OWNER#" + ownerID }

func (r *MediaRepository) Create(ctx context.Context, m *domain.Media) error {
	now := m.CreatedAt.UTC().Format(time.RFC3339Nano)
	item := mediaItem{
		PK:          mediaPK(m.MediaID),
		SK:          mediaSK(),
		GSI1PK:      ownerGSI1PK(m.OwnerID),
		GSI1SK:      fmt.Sprintf("STATUS#%s#CREATED#%s", m.Status, now),
		GSI2PK:      "STATUS#" + string(m.Status),
		GSI2SK:      "CREATED#" + now,
		MediaID:     m.MediaID,
		OwnerID:     m.OwnerID,
		DeliveryID:  m.DeliveryID,
		FileName:    m.FileName,
		ContentType: m.ContentType,
		MediaType:   string(m.MediaType),
		Size:        m.Size,
		Checksum:    m.Checksum,
		ObjectKey:   m.ObjectKey,
		Status:      string(m.Status),
		CreatedAt:   now,
		UpdatedAt:   now,
	}

	av, err := attributevalue.MarshalMap(item)
	if err != nil {
		return fmt.Errorf("marshal media item: %w", err)
	}

	_, err = r.client.PutItem(ctx, &dynamodb.PutItemInput{
		TableName:           aws.String(r.tableName),
		Item:                av,
		ConditionExpression: aws.String("attribute_not_exists(PK)"),
	})
	if err != nil {
		return fmt.Errorf("DynamoDB PutItem media %q: %w", m.MediaID, err)
	}
	return nil
}

func (r *MediaRepository) GetByID(ctx context.Context, mediaID string) (*domain.Media, error) {
	out, err := r.client.GetItem(ctx, &dynamodb.GetItemInput{
		TableName: aws.String(r.tableName),
		Key: map[string]types.AttributeValue{
			"PK": &types.AttributeValueMemberS{Value: mediaPK(mediaID)},
			"SK": &types.AttributeValueMemberS{Value: mediaSK()},
		},
	})
	if err != nil {
		return nil, fmt.Errorf("DynamoDB GetItem media %q: %w", mediaID, err)
	}
	if out.Item == nil {
		return nil, domain.ErrMediaNotFound
	}

	var item mediaItem
	if err := attributevalue.UnmarshalMap(out.Item, &item); err != nil {
		return nil, fmt.Errorf("unmarshal media item: %w", err)
	}
	return itemToMedia(&item)
}

// UpdateStatus atomically transitions Status and GSI2_PK on the base table.
// Note: PK and SK are immutable base-table keys, and GSI1_SK retains its
// initial STATUS#<status>#CREATED#<createdAt> value written on Create so no
// extra GetItem read is required; Status is the authoritative current status.
func (r *MediaRepository) UpdateStatus(ctx context.Context, mediaID string, expectedCurrent, next domain.MediaStatus) error {
	now := time.Now().UTC().Format(time.RFC3339Nano)
	_, err := r.client.UpdateItem(ctx, &dynamodb.UpdateItemInput{
		TableName: aws.String(r.tableName),
		Key: map[string]types.AttributeValue{
			"PK": &types.AttributeValueMemberS{Value: mediaPK(mediaID)},
			"SK": &types.AttributeValueMemberS{Value: mediaSK()},
		},
		UpdateExpression:    aws.String("SET #st = :next, UpdatedAt = :now, GSI2_PK = :gsi2pk"),
		ConditionExpression: aws.String("#st = :current"),
		ExpressionAttributeNames: map[string]string{
			"#st": "Status",
		},
		ExpressionAttributeValues: map[string]types.AttributeValue{
			":current": &types.AttributeValueMemberS{Value: string(expectedCurrent)},
			":next":    &types.AttributeValueMemberS{Value: string(next)},
			":now":     &types.AttributeValueMemberS{Value: now},
			":gsi2pk":  &types.AttributeValueMemberS{Value: "STATUS#" + string(next)},
		},
	})
	if err != nil {
		return fmt.Errorf("DynamoDB UpdateStatus media %q (%s->%s): %w", mediaID, expectedCurrent, next, err)
	}
	return nil
}

func (r *MediaRepository) ListByOwner(ctx context.Context, ownerID string, limit int, cursor string) ([]*domain.Media, string, error) {
	input := &dynamodb.QueryInput{
		TableName:              aws.String(r.tableName),
		IndexName:              aws.String("GSI1"),
		KeyConditionExpression: aws.String("GSI1_PK = :pk"),
		ExpressionAttributeValues: map[string]types.AttributeValue{
			":pk": &types.AttributeValueMemberS{Value: ownerGSI1PK(ownerID)},
		},
		Limit:            aws.Int32(int32(limit)),
		ScanIndexForward: aws.Bool(false), // newest first
	}

	if cursor != "" {
		startKey, err := decodeMediaCursor(cursor, ownerID)
		if err != nil {
			return nil, "", fmt.Errorf("DynamoDB Query ListByOwner invalid cursor: %w", err)
		}
		input.ExclusiveStartKey = startKey
	}

	out, err := r.client.Query(ctx, input)
	if err != nil {
		return nil, "", fmt.Errorf("DynamoDB Query ListByOwner %q: %w", ownerID, err)
	}

	items := make([]*domain.Media, 0, len(out.Items))
	for _, raw := range out.Items {
		var mi mediaItem
		if err := attributevalue.UnmarshalMap(raw, &mi); err != nil {
			continue
		}
		m, err := itemToMedia(&mi)
		if err == nil {
			items = append(items, m)
		}
	}

	var nextCursor string
	if out.LastEvaluatedKey != nil {
		nextCursor = encodeMediaCursor(out.LastEvaluatedKey)
	}
	return items, nextCursor, nil
}

type mediaCursor struct {
	PK     string `json:"pk"`
	SK     string `json:"sk"`
	GSI1PK string `json:"gsi1_pk"`
	GSI1SK string `json:"gsi1_sk"`
}

func encodeMediaCursor(key map[string]types.AttributeValue) string {
	var c mediaCursor
	if v, ok := key["PK"].(*types.AttributeValueMemberS); ok {
		c.PK = v.Value
	}
	if v, ok := key["SK"].(*types.AttributeValueMemberS); ok {
		c.SK = v.Value
	}
	if v, ok := key["GSI1_PK"].(*types.AttributeValueMemberS); ok {
		c.GSI1PK = v.Value
	}
	if v, ok := key["GSI1_SK"].(*types.AttributeValueMemberS); ok {
		c.GSI1SK = v.Value
	}
	if c.PK == "" {
		return ""
	}
	raw, err := json.Marshal(c)
	if err != nil {
		return ""
	}
	return base64.RawURLEncoding.EncodeToString(raw)
}

func decodeMediaCursor(cursor, ownerID string) (map[string]types.AttributeValue, error) {
	raw, err := base64.RawURLEncoding.DecodeString(cursor)
	if err != nil {
		return nil, fmt.Errorf("invalid base64: %w", err)
	}
	var c mediaCursor
	if err := json.Unmarshal(raw, &c); err != nil {
		return nil, fmt.Errorf("invalid json: %w", err)
	}
	if c.PK == "" || c.SK == "" || c.GSI1PK == "" || c.GSI1SK == "" {
		return nil, fmt.Errorf("incomplete cursor key")
	}
	if c.GSI1PK != ownerGSI1PK(ownerID) {
		return nil, fmt.Errorf("cursor owner mismatch")
	}
	return map[string]types.AttributeValue{
		"PK":      &types.AttributeValueMemberS{Value: c.PK},
		"SK":      &types.AttributeValueMemberS{Value: c.SK},
		"GSI1_PK": &types.AttributeValueMemberS{Value: c.GSI1PK},
		"GSI1_SK": &types.AttributeValueMemberS{Value: c.GSI1SK},
	}, nil
}

func (r *MediaRepository) Delete(ctx context.Context, mediaID string) error {
	return r.UpdateStatus(ctx, mediaID, domain.MediaStatusDeleting, domain.MediaStatusDeleted)
}

func itemToMedia(item *mediaItem) (*domain.Media, error) {
	createdAt, _ := time.Parse(time.RFC3339Nano, item.CreatedAt)
	updatedAt, _ := time.Parse(time.RFC3339Nano, item.UpdatedAt)
	return &domain.Media{
		MediaID:     item.MediaID,
		OwnerID:     item.OwnerID,
		DeliveryID:  item.DeliveryID,
		FileName:    item.FileName,
		ContentType: item.ContentType,
		MediaType:   domain.MediaType(item.MediaType),
		Size:        item.Size,
		Checksum:    item.Checksum,
		ObjectKey:   item.ObjectKey,
		Status:      domain.MediaStatus(item.Status),
		CreatedAt:   createdAt,
		UpdatedAt:   updatedAt,
	}, nil
}
