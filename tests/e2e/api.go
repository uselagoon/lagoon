//go:build e2e

package e2e

import (
	"bytes"
	"embed"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os/exec"
	"strings"
	"testing"
	"text/template"
	"time"

	"github.com/golang-jwt/jwt"
)

//go:embed gql/*.gql
var gqlFS embed.FS

var gqlTemplates = template.Must(template.New("gql").Option("missingkey=zero").ParseFS(gqlFS, "gql/*.gql"))

// Vars is the set of template/payload variables for a request.
type Vars map[string]any

// RenderGQL renders the named graphql template (file name without extension).
func RenderGQL(t *testing.T, name string, vars Vars) string {
	t.Helper()
	var buf bytes.Buffer
	if err := gqlTemplates.ExecuteTemplate(&buf, name+".gql", vars); err != nil {
		t.Fatalf("render gql %s: %v", name, err)
	}
	return strings.ReplaceAll(buf.String(), "<no value>", "")
}

// Client talks to the Lagoon API as either the admin or a ssh-grant user.
type Client struct {
	cfg   Config
	http  *http.Client
	grant map[string]any
}

func NewClient(cfg Config) *Client {
	return &Client{cfg: cfg, http: &http.Client{Timeout: 60 * time.Second}}
}

// AdminToken mints a legacy admin JWT signed with the shared secret.
func (c *Client) AdminToken(t *testing.T) string {
	t.Helper()
	tok := jwt.NewWithClaims(jwt.SigningMethodHS256, jwt.MapClaims{
		"role": "admin", "iss": c.cfg.JWTUser, "aud": c.cfg.JWTAudience, "sub": c.cfg.JWTUser,
	})
	s, err := tok.SignedString([]byte(c.cfg.JWTSecret))
	if err != nil {
		t.Fatalf("sign admin token: %v", err)
	}
	return s
}

// SSHGrant fetches a keycloak grant via the ssh token service.
func (c *Client) SSHGrant(t *testing.T, host, port string) string {
	t.Helper()
	out, err := exec.Command("ssh", "lagoon@"+host, "-p", port, "grant").Output()
	if err != nil {
		t.Fatalf("ssh grant: %v", err)
	}
	var grant map[string]any
	if err := json.Unmarshal(out, &grant); err != nil {
		t.Fatalf("parse grant %q: %v", out, err)
	}
	c.grant = grant
	tok, _ := grant["access_token"].(string)
	return tok
}

// UserToken returns a refreshed user token, fetching an initial grant over ssh if needed.
func (c *Client) UserToken(t *testing.T) string {
	t.Helper()
	if c.grant == nil {
		return c.SSHGrant(t, c.cfg.SSHTokenHost, c.cfg.SSHTokenPort)
	}
	form := url.Values{
		"client_id":     {"auth-server"},
		"client_secret": {c.cfg.KeycloakSecret},
		"grant_type":    {"refresh_token"},
		"refresh_token": {fmt.Sprint(c.grant["refresh_token"])},
	}
	resp, err := c.http.PostForm(c.cfg.KeycloakURL+"/auth/realms/lagoon/protocol/openid-connect/token", form)
	if err != nil {
		t.Fatalf("refresh token: %v", err)
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(resp.Body)
	var grant map[string]any
	if err := json.Unmarshal(body, &grant); err != nil || grant["access_token"] == nil {
		t.Fatalf("refresh token response: %s", body)
	}
	c.grant = grant
	return grant["access_token"].(string)
}

// GraphQL posts a query and returns the decoded "data" object. Errors in the response fail the test.
func (c *Client) GraphQL(t *testing.T, token, query string) map[string]any {
	t.Helper()
	data, err := c.GraphQLErr(token, query)
	if err != nil {
		t.Fatalf("graphql: %v", err)
	}
	return data
}

// GraphQLErr is like GraphQL but returns the error so callers can retry.
func (c *Client) GraphQLErr(token, query string) (map[string]any, error) {
	payload, _ := json.Marshal(map[string]string{"query": query})
	req, _ := http.NewRequest(http.MethodPost, c.cfg.GraphQLURL, bytes.NewReader(payload))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+token)
	resp, err := c.http.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(resp.Body)
	var out struct {
		Data   map[string]any `json:"data"`
		Errors []any          `json:"errors"`
	}
	if err := json.Unmarshal(body, &out); err != nil {
		return nil, fmt.Errorf("decode response %q: %w", body, err)
	}
	if len(out.Errors) > 0 {
		return out.Data, fmt.Errorf("graphql errors: %v", out.Errors)
	}
	return out.Data, nil
}

// AdminQuery renders a template and runs it with an admin token.
func (c *Client) AdminQuery(t *testing.T, name string, vars Vars) map[string]any {
	t.Helper()
	return c.GraphQL(t, c.AdminToken(t), RenderGQL(t, name, vars))
}

// UserQuery renders a template and runs it with a refreshed user token.
func (c *Client) UserQuery(t *testing.T, name string, vars Vars) map[string]any {
	t.Helper()
	return c.GraphQL(t, c.UserToken(t), RenderGQL(t, name, vars))
}

// String reads a string value out of a decoded response using a path of keys.
func String(data any, path ...string) string {
	cur := data
	for _, key := range path {
		m, ok := cur.(map[string]any)
		if !ok {
			return ""
		}
		cur = m[key]
	}
	if cur == nil {
		return ""
	}
	return fmt.Sprint(cur)
}
