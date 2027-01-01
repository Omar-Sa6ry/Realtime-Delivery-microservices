package s3

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"os"
	"strings"

	"github.com/aws/aws-sdk-go-v2/aws"
	awsconfig "github.com/aws/aws-sdk-go-v2/config"
	"github.com/aws/aws-sdk-go-v2/credentials"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/aws-sdk-go-v2/service/s3/types"
)

type Client struct {
	s3Client        *s3.Client
	presigner       *s3.PresignClient
	publicPresigner *s3.PresignClient
	bucketName      string
	publicEndpoint  string
	sseKMS          bool
}

func NewClient(ctx context.Context, region, accessKeyID, secretKey, bucketName, endpoint, publicEndpoint string) (*Client, error) {
	optFns := []func(*awsconfig.LoadOptions) error{
		awsconfig.WithRegion(region),
	}

	if accessKeyID != "" && secretKey != "" {
		optFns = append(optFns, awsconfig.WithCredentialsProvider(
			credentials.NewStaticCredentialsProvider(accessKeyID, secretKey, ""),
		))
	}

	cfg, err := awsconfig.LoadDefaultConfig(ctx, optFns...)
	if err != nil {
		return nil, fmt.Errorf("load AWS config for S3: %w", err)
	}

	var s3Options []func(*s3.Options)
	if endpoint != "" {
		s3Options = append(s3Options, func(o *s3.Options) {
			o.BaseEndpoint = aws.String(endpoint)
			o.UsePathStyle = true
		})
	}

	s3c := s3.NewFromConfig(cfg, s3Options...)
	trimmedPublic := strings.TrimSuffix(publicEndpoint, "/")
	presigner := s3.NewPresignClient(s3c)
	var publicPresigner *s3.PresignClient
	if trimmedPublic != "" {
		// Sign directly against the public endpoint so the SigV4 Host header matches.
		pubClient := s3.NewFromConfig(cfg, func(o *s3.Options) {
			o.BaseEndpoint = aws.String(trimmedPublic)
			o.UsePathStyle = true
		})
		publicPresigner = s3.NewPresignClient(pubClient)
		presigner = publicPresigner
	}

	return &Client{
		s3Client:        s3c,
		presigner:       presigner,
		publicPresigner: publicPresigner,
		bucketName:      bucketName,
		publicEndpoint:  trimmedPublic,
		sseKMS:          endpoint == "",
	}, nil
}

func (c *Client) presignableURL(raw string) string {
	// URLs created via publicPresigner already have the correct signed host/scheme.
	if c.publicPresigner != nil || c.publicEndpoint == "" {
		return raw
	}
	u, err := url.Parse(raw)
	if err != nil {
		return raw
	}
	pub, err := url.Parse(c.publicEndpoint)
	if err != nil {
		return raw
	}
	u.Scheme = pub.Scheme
	u.Host = pub.Host
	return u.String()
}

func (c *Client) EnsureBucketExists(ctx context.Context) error {
	_, err := c.s3Client.CreateBucket(ctx, &s3.CreateBucketInput{
		Bucket: aws.String(c.bucketName),
	})
	if err != nil {
		var owned *types.BucketAlreadyOwnedByYou
		var exists *types.BucketAlreadyExists
		if errors.As(err, &owned) || errors.As(err, &exists) {
			return nil
		}
		return fmt.Errorf("create bucket %q: %w", c.bucketName, err)
	}
	return nil
}

func (c *Client) EnsureBucketPolicy(ctx context.Context) error {
	_, err := c.s3Client.PutPublicAccessBlock(ctx, &s3.PutPublicAccessBlockInput{
		Bucket: aws.String(c.bucketName),
		PublicAccessBlockConfiguration: &types.PublicAccessBlockConfiguration{
			BlockPublicAcls:       aws.Bool(true),
			BlockPublicPolicy:     aws.Bool(true),
			IgnorePublicAcls:      aws.Bool(true),
			RestrictPublicBuckets: aws.Bool(true),
		},
	})
	if err != nil {
		return fmt.Errorf("put public access block on bucket %q: %w", c.bucketName, err)
	}
	return nil
}

func (c *Client) EnsureBucketLifecycle(ctx context.Context, abortAfterDays int) error {
	if abortAfterDays < 1 {
		return fmt.Errorf("invalid multipart lifecycle days: %d", abortAfterDays)
	}
	_, err := c.s3Client.PutBucketLifecycleConfiguration(ctx, &s3.PutBucketLifecycleConfigurationInput{
		Bucket: aws.String(c.bucketName),
		LifecycleConfiguration: &types.BucketLifecycleConfiguration{
			Rules: []types.LifecycleRule{
				{
					ID:     aws.String("abort-incomplete-multipart-uploads"),
					Status: types.ExpirationStatusEnabled,
					Filter: &types.LifecycleRuleFilterMemberPrefix{Value: ""},
					AbortIncompleteMultipartUpload: &types.AbortIncompleteMultipartUpload{
						DaysAfterInitiation: aws.Int32(int32(abortAfterDays)),
					},
				},
			},
		},
	})
	if err != nil {
		return fmt.Errorf("configure S3 multipart lifecycle for bucket %q: %w", c.bucketName, err)
	}
	return nil
}

func corsAllowedOrigins() []string {
	raw := strings.TrimSpace(os.Getenv("S3_CORS_ALLOWED_ORIGINS"))
	if raw == "" {
		return []string{"http://localhost:5173", "http://localhost:3000"}
	}
	parts := strings.Split(raw, ",")
	origins := make([]string, 0, len(parts))
	for _, part := range parts {
		if origin := strings.TrimSpace(part); origin != "" {
			origins = append(origins, origin)
		}
	}
	if len(origins) == 0 {
		return []string{"http://localhost:5173", "http://localhost:3000"}
	}
	return origins
}

func (c *Client) EnsureBucketCORS(ctx context.Context) error {
	_, err := c.s3Client.PutBucketCors(ctx, &s3.PutBucketCorsInput{
		Bucket: aws.String(c.bucketName),
		CORSConfiguration: &types.CORSConfiguration{
			CORSRules: []types.CORSRule{
				{
					AllowedOrigins: corsAllowedOrigins(),
					AllowedMethods: []string{"GET", "PUT", "POST", "HEAD"},
					AllowedHeaders: []string{"*"},
					ExposeHeaders:  []string{"ETag", "x-amz-request-id"},
					MaxAgeSeconds:  aws.Int32(3600),
				},
			},
		},
	})
	if err != nil {
		return fmt.Errorf("put CORS on bucket %q: %w", c.bucketName, err)
	}
	return nil
}
