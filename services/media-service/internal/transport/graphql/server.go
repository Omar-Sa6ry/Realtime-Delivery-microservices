package graphql

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strings"
	"time"

	sharedauth "github.com/Omar-Sa6ry/Realtime-Delivery-microservices/packages/go/auth"
	sharedconstants "github.com/Omar-Sa6ry/Realtime-Delivery-microservices/packages/go/constants"
	sharedlogging "github.com/Omar-Sa6ry/Realtime-Delivery-microservices/packages/go/logging"
	sharedmetrics "github.com/Omar-Sa6ry/Realtime-Delivery-microservices/packages/go/metrics"
	"github.com/Omar-Sa6ry/Realtime-Delivery-microservices/services/media-service/internal/i18n"
	gql "github.com/graphql-go/graphql"
)

const graphqlPath = "/media/graphql"

type graphqlRequest struct {
	Query         string                 `json:"query"`
	OperationName string                 `json:"operationName"`
	Variables     map[string]interface{} `json:"variables"`
}

type Server struct {
	schema     gql.Schema
	port       string
	httpServer *http.Server
}

func NewServer(handler *Handler, port string) (*Server, error) {
	schema, err := buildSchema(handler)
	if err != nil {
		return nil, fmt.Errorf("build graphql schema: %w", err)
	}
	return &Server{schema: schema, port: port}, nil
}

func (s *Server) Serve(ctx context.Context) error {
	mux := http.NewServeMux()
	mux.HandleFunc(graphqlPath, s.handleGraphQL)
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("ok"))
	})

	var handler http.Handler = mux
	handler = sharedmetrics.HTTPMetricsMiddleware(handler)

	s.httpServer = &http.Server{
		Addr:              fmt.Sprintf(":%s", s.port),
		Handler:           handler,
		ReadHeaderTimeout: 10 * time.Second,
	}

	go func() {
		<-ctx.Done()
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		if err := s.httpServer.Shutdown(shutdownCtx); err != nil {
			slog.Error("GraphQL server shutdown error", "error", err)
		}
	}()

	slog.Info("GraphQL server starting", "port", s.port, "path", graphqlPath)
	if err := s.httpServer.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		return fmt.Errorf("graphql serve: %w", err)
	}
	return nil
}

func (s *Server) handleGraphQL(w http.ResponseWriter, r *http.Request) {
	ctx := requestContext(r)

	var params gql.Params
	switch r.Method {
	case http.MethodPost:
		var body graphqlRequest
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			writeError(w, http.StatusBadRequest, fmt.Errorf("invalid GraphQL request: %w", err))
			return
		}
		params = gql.Params{
			Schema:         s.schema,
			RequestString:  body.Query,
			VariableValues: body.Variables,
			OperationName:  body.OperationName,
			Context:        ctx,
		}
	case http.MethodGet:
		query := r.URL.Query().Get("query")
		if isMutationOperation(query) {
			w.Header().Set("Allow", "POST")
			writeError(w, http.StatusMethodNotAllowed, errors.New("mutations are not allowed over GET"))
			return
		}
		variables, err := parseVariables(r.URL.Query().Get("variables"))
		if err != nil {
			writeError(w, http.StatusBadRequest, err)
			return
		}
		params = gql.Params{
			Schema:         s.schema,
			RequestString:  query,
			VariableValues: variables,
			OperationName:  r.URL.Query().Get("operationName"),
			Context:        ctx,
		}
	default:
		w.Header().Set("Allow", "GET, POST")
		writeError(w, http.StatusMethodNotAllowed, errors.New("only GET and POST requests are supported"))
		return
	}

	result := gql.Do(params)
	writeJSON(w, result)
}

func isMutationOperation(query string) bool {
	query = strings.TrimPrefix(query, "\ufeff")
	i := 0
	n := len(query)
	for i < n {
		c := query[i]
		if c == ' ' || c == '\t' || c == '\r' || c == '\n' || c == ',' {
			i++
			continue
		}
		if c == '#' {
			for i < n && query[i] != '\n' {
				i++
			}
			continue
		}
		break
	}
	if !strings.HasPrefix(query[i:], "mutation") {
		return false
	}
	if i+len("mutation") == n {
		return true
	}
	next := query[i+len("mutation")]
	return !(next >= 'a' && next <= 'z' || next >= 'A' && next <= 'Z' || next >= '0' && next <= '9' || next == '_')
}

func requestContext(r *http.Request) context.Context {
	ctx := r.Context()
	var userID, userRole string
	if authHeader := r.Header.Get("Authorization"); authHeader != "" {
		// Always verify JWT when Authorization is present; never allow header spoofing.
		if claims, err := sharedauth.Authenticate(authHeader); err == nil {
			userID = claims.UserID()
			userRole = claims.Role
		}
	} else {
		userID = r.Header.Get(sharedconstants.HeaderXUserId)
		userRole = r.Header.Get(sharedconstants.HeaderXUserRole)
	}
	lang := r.Header.Get("x-lang")
	if lang == "" {
		lang = r.Header.Get("X-Lang")
	}
	if lang == "" {
		lang = r.URL.Query().Get("lang")
	}
	if lang == "" {
		lang = r.Header.Get("Accept-Language")
	}
	ctx = i18n.WithLanguage(ctx, lang)

	ctx = context.WithValue(ctx, "user_role", userRole)
	ctx = sharedlogging.WithLogContext(ctx, sharedlogging.LogContext{
		TraceID: r.Header.Get(sharedconstants.HeaderXCorrelationId),
		UserID:  userID,
		Method:  r.Method,
		Path:    r.URL.Path,
	})
	return ctx
}

func parseVariables(raw string) (map[string]interface{}, error) {
	if raw == "" {
		return nil, nil
	}
	var variables map[string]interface{}
	if err := json.Unmarshal([]byte(raw), &variables); err != nil {
		return nil, fmt.Errorf("invalid GraphQL variables: %w", err)
	}
	return variables, nil
}

func writeJSON(w http.ResponseWriter, v interface{}) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	if err := json.NewEncoder(w).Encode(v); err != nil {
		slog.Error("Failed to write GraphQL response", "error", err)
	}
}

func writeError(w http.ResponseWriter, status int, err error) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]interface{}{
		"errors": []interface{}{
			map[string]interface{}{"message": err.Error()},
		},
	})
}