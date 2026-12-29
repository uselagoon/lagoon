//go:build e2e

package e2e

import (
	"fmt"
	"os"
	"strings"
)

// Config holds the environment-derived settings the old ansible test_vars.yaml provided.
type Config struct {
	WebhookURL        string
	GraphQLURL        string
	APIBaseURL        string
	LocalGitURL       string
	LocalGitHTTPURL   string
	GitRepoPrefix     string
	SSHHost           string
	SSHPort           string
	SSHPortalHost     string
	SSHPortalPort     string
	SSHTokenHost      string
	SSHTokenPort      string
	ClusterType       string
	RouteSuffix       string
	RouteSuffixHTTPS  string
	DeletedStatusCode int
	KeycloakURL       string
	KeycloakSecret    string
	JWTSecret         string
	JWTAudience       string
	JWTUser           string
	FilesDir          string
	WorkDir           string
}

func getenv(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

// LoadConfig reads configuration from the same environment variables the ansible entrypoint used.
func LoadConfig() Config {
	apiBase := fmt.Sprintf("%s://%s:%s", os.Getenv("API_PROTOCOL"), os.Getenv("API_HOST"), os.Getenv("API_PORT"))
	deleted := 503
	if v := os.Getenv("DELETED_STATUS_CODE"); v != "" {
		fmt.Sscanf(v, "%d", &deleted)
	}
	return Config{
		WebhookURL:        fmt.Sprintf("%s://%s:%s", os.Getenv("WEBHOOK_PROTOCOL"), os.Getenv("WEBHOOK_HOST"), os.Getenv("WEBHOOK_PORT")),
		GraphQLURL:        apiBase + "/graphql",
		APIBaseURL:        apiBase + "/",
		LocalGitURL:       fmt.Sprintf("ssh://git@%s:%s/git", os.Getenv("GIT_HOST"), os.Getenv("GIT_PORT")),
		LocalGitHTTPURL:   fmt.Sprintf("http://%s:8080/git", os.Getenv("GIT_HOST")),
		GitRepoPrefix:     os.Getenv("GIT_REPO_PREFIX"),
		SSHHost:           os.Getenv("SSH_HOST"),
		SSHPort:           os.Getenv("SSH_PORT"),
		SSHPortalHost:     os.Getenv("SSH_PORTAL_HOST"),
		SSHPortalPort:     os.Getenv("SSH_PORTAL_PORT"),
		SSHTokenHost:      os.Getenv("SSH_TOKEN_HOST"),
		SSHTokenPort:      os.Getenv("SSH_TOKEN_PORT"),
		ClusterType:       os.Getenv("CLUSTER_TYPE"),
		RouteSuffix:       fmt.Sprintf("%s:%s", os.Getenv("ROUTE_SUFFIX_HTTP"), os.Getenv("ROUTE_SUFFIX_HTTP_PORT")),
		RouteSuffixHTTPS:  fmt.Sprintf("%s:%s", os.Getenv("ROUTE_SUFFIX_HTTPS"), os.Getenv("ROUTE_SUFFIX_HTTPS_PORT")),
		DeletedStatusCode: deleted,
		KeycloakURL:       getenv("KEYCLOAK_URL", "http://keycloak:8080"),
		KeycloakSecret:    os.Getenv("KEYCLOAK_AUTH_SERVER_CLIENT_SECRET"),
		JWTSecret:         getenv("JWTSECRET", "super-secret-string"),
		JWTAudience:       getenv("JWTAUDIENCE", "api.dev"),
		JWTUser:           getenv("JWTUSER", "test-suite"),
		FilesDir:          getenv("E2E_FILES_DIR", "/e2e/files"),
		WorkDir:           getenv("E2E_WORK_DIR", os.TempDir()),
	}
}

// DNSName mirrors the ansible regex_replace('_', '-') / ('/', '-') used to build namespaces and hosts.
func DNSName(s string) string {
	return strings.NewReplacer("_", "-", "/", "-").Replace(s)
}

// Namespace returns the kubernetes namespace for a project/environment pair.
func Namespace(project, branch string) string {
	return DNSName(project) + "-" + DNSName(branch)
}

// RouteURL builds http://<service>.<project>.<env>.<route suffix>.
func (c Config) RouteURL(service, project, env string) string {
	return fmt.Sprintf("http://%s.%s.%s.%s", service, DNSName(project), DNSName(env), c.RouteSuffix)
}

// RouteURLHTTPS builds https://<service>.<project>.<env>.<https route suffix>.
func (c Config) RouteURLHTTPS(service, project, env string) string {
	return fmt.Sprintf("https://%s.%s.%s.%s", service, DNSName(project), DNSName(env), c.RouteSuffixHTTPS)
}

// ProjectName returns the CI project name for a suite, e.g. ci-generic-<cluster>.
func (c Config) ProjectName(suite string) string {
	return fmt.Sprintf("ci-%s-%s", suite, c.ClusterType)
}
