//go:build e2e

package e2e

import (
	"fmt"
	"os"
	"testing"
)

// TestNginx covers nginx routing behaviour across several deploys: insecure/HTTPS handling,
// redirects, HSTS, basic auth, custom routes via LAGOON_ROUTES_JSON and a custom router pattern.
func TestNginx(t *testing.T) {
	// Load settings and derive project, branch and namespace.
	cfg := LoadConfig()
	api := NewClient(cfg)
	project := cfg.ProjectName("nginx")
	branch := "nginx"
	namespace := Namespace(project, branch)
	const hello = "Hello World!"
	const hsts = "max-age=15768000"

	// Precompute the URLs and hostnames used by the checks: default and router-pattern forms, http and https.
	nginxHTTP := cfg.RouteURL("nginx", project, branch)
	nginxHTTPS := cfg.RouteURLHTTPS("nginx", project, branch)
	basicHTTP := cfg.RouteURL("nginx-basic-auth", project, branch)
	basicHTTPS := cfg.RouteURLHTTPS("nginx-basic-auth", project, branch)
	hostHTTP := fmt.Sprintf("nginx.%s.%s.%s", DNSName(project), DNSName(branch), cfg.RouteSuffix)
	hostHTTPS := fmt.Sprintf("nginx.%s.%s.%s", DNSName(project), DNSName(branch), cfg.RouteSuffixHTTPS)
	patternHTTP := routerPatternURLD(cfg, "nginx", project, branch, false)
	patternHTTPS := routerPatternURLD(cfg, "nginx", project, branch, true)
	patternHostHTTP := fmt.Sprintf("nginx-%s-%s.%s", DNSName(project), DNSName(branch), cfg.RouteSuffix)
	redirectDot := fmt.Sprintf("https://nginx.%s.%s.%s", DNSName(project), DNSName(branch), os.Getenv("ROUTE_SUFFIX_HTTPS"))
	redirectDash := fmt.Sprintf("https://nginx-%s-%s.%s", DNSName(project), DNSName(branch), os.Getenv("ROUTE_SUFFIX_HTTPS"))

	// Create the project and its git repo.
	repo := InitRepo(t, cfg, "nginx.git")
	api.AddProject(t, project, ProjectOpts{GitURL: repo.URL()})

	// Deploy 1: start from a clean state with no custom routes JSON, no leftover ingress and default router pattern.
	repo.AddFilesAndPush(t, "nginx/first", branch)
	deleteEnvVariableD(t, api, project, branch, "LAGOON_ROUTES_JSON")
	deleteIngressD(namespace, "test1.example.com")
	updateRouterPatternD(t, api, project, "")
	api.DeployBranch(t, project, branch, "")
	expectDeploymentSourceD(t, api, namespace, "ci-customer-user-rsa@example.com", "API")

	// Check basic routing, insecure policies, HSTS, redirects and basic auth on the first config.
	Request{URL: basicHTTPS, Host: "test1.example.com"}.ReturnCode(t, cfg.DeletedStatusCode)
	Request{URL: nginxHTTP}.ContentContains(t, hello)
	Request{URL: nginxHTTPS, Host: hostHTTPS}.ContentContains(t, hello)
	Request{URL: nginxHTTP, Host: "insecure-allow.com"}.ContentContains(t, hello)
	Request{URL: nginxHTTPS, Host: "insecure-allow.com"}.ContentContains(t, hello)
	Request{URL: nginxHTTP, Host: "insecure-redirect.com"}.Redirects(t, "https://insecure-redirect.com/?$")
	Request{URL: nginxHTTPS, Host: "insecure-redirect.com"}.ContentContains(t, hello)
	if runSkipOnKubernetesD() {
		Request{URL: nginxHTTP, Host: "insecure-none.com"}.ReturnCode(t, 503)
	}
	Request{URL: nginxHTTPS, Host: "insecure-none.com"}.ContentContains(t, hello)
	Request{URL: nginxHTTPS, Host: "moving-route.com"}.ContentContains(t, hello)
	Request{URL: nginxHTTPS, Host: "hsts-header.com"}.HeaderEquals(t, "Strict-Transport-Security", hsts)
	Request{URL: nginxHTTPS, Host: "hsts-header-null.com"}.HeaderAbsent(t, "Strict-Transport-Security")
	Request{URL: nginxHTTP + "/redirect-no-preserve/should/be/missing?arg1"}.Redirects(t, "foo.com$")
	Request{URL: nginxHTTP + "/redirect-preserve/should/be/existing?arg1"}.Redirects(t, `foo.com/redirect-preserve/should/be/existing\?arg1$`)
	Request{URL: nginxHTTP + "/redirect-preserve-uri-only/should/be/existing?should-be-gone"}.Redirects(t, "foo.com/redirect-preserve-uri-only/should/be/existing$")
	Request{URL: nginxHTTP + "/redirect-strip-args-handling/should/be/existing?arg1"}.Redirects(t, `foo.com/should/be/existing\?arg1$`)
	Request{URL: basicHTTP}.ReturnCode(t, 401)
	Request{URL: basicHTTP, User: "username", Password: "password"}.ContentContains(t, hello)
	Request{URL: cfg.RouteURL("nginx-basic-auth-disable", project, branch)}.ContentContains(t, hello)
	Request{URL: basicHTTPS, Host: "nginx-basic-auth.com", User: "username", Password: "password"}.ContentContains(t, hello)

	// Deploy 2: the second config flips several route settings, so check they changed.
	repo.AddFilesAndPush(t, "nginx/second", branch)
	api.DeployBranch(t, project, branch, "")

	// Default host now redirects to https; insecure policies and HSTS behaviour have changed.
	Request{URL: nginxHTTP}.Redirects(t, redirectDot)
	Request{URL: nginxHTTP, Host: hostHTTP}.Redirects(t, redirectDot)
	if runSkipOnKubernetesD() {
		Request{URL: nginxHTTP, Host: "insecure-allow.com"}.ReturnCode(t, 503)
	}
	Request{URL: nginxHTTP, Host: "insecure-redirect.com"}.Redirects(t, "https://insecure-redirect.com/?$")
	Request{URL: nginxHTTP, Host: "insecure-none.com"}.ContentContains(t, hello)
	Request{URL: basicHTTPS, Host: "moving-route.com"}.ReturnCode(t, 401)
	Request{URL: nginxHTTPS, Host: "hsts-header-null.com"}.HeaderEquals(t, "Strict-Transport-Security", hsts)
	Request{URL: nginxHTTPS, Host: "hsts-header.com"}.HeaderAbsent(t, "Strict-Transport-Security")

	// Deploy 3: add a custom route via LAGOON_ROUTES_JSON (base64 build variable) and expect it to serve.
	addEnvVariableD(t, api, project, branch, "LAGOON_ROUTES_JSON", "eyJyb3V0ZXMiOlt7ImRvbWFpbiI6InRlc3QxLmV4YW1wbGUuY29tIiwic2VydmljZSI6Im5naW54IiwidGxzLWFjbWUiOmZhbHNlLCJtb25pdG9yaW5nLXBhdGgiOiIvYnlwYXNzLWNhY2hlIn1dfQo=", "BUILD")
	api.DeployBranch(t, project, branch, "")

	Request{URL: basicHTTPS, Host: "test1.example.com"}.ReturnCode(t, 200)

	// Deploy 4: drop the JSON and use a custom router pattern, then repeat the checks on the pattern URLs.
	deleteEnvVariableD(t, api, project, branch, "LAGOON_ROUTES_JSON")
	updateRouterPatternD(t, api, project, "${service}-${project}-${environment}."+os.Getenv("ROUTE_SUFFIX_HTTP"))
	api.DeployBranch(t, project, branch, "")

	Request{URL: patternHTTP}.Redirects(t, redirectDash)
	Request{URL: patternHTTP, Host: patternHostHTTP}.Redirects(t, redirectDash)
	if runSkipOnKubernetesD() {
		Request{URL: patternHTTP, Host: "insecure-allow.com"}.ReturnCode(t, 503)
	}
	Request{URL: patternHTTP, Host: "insecure-redirect.com"}.Redirects(t, "https://insecure-redirect.com/?$")
	Request{URL: patternHTTP, Host: "insecure-none.com"}.ContentContains(t, hello)
	Request{URL: basicHTTPS, Host: "moving-route.com"}.ReturnCode(t, 401)
	Request{URL: patternHTTPS, Host: "hsts-header-null.com"}.HeaderEquals(t, "Strict-Transport-Security", hsts)
	Request{URL: patternHTTPS, Host: "hsts-header.com"}.HeaderAbsent(t, "Strict-Transport-Security")

	// Redeploy latest and confirm the source is still the API and the build completes.
	api.DeployLatest(t, project, branch)
	expectDeploymentSourceD(t, api, namespace, "ci-customer-user-rsa@example.com", "API")
	api.ExpectDeploymentStatus(t, namespace, "complete")

	// Clean up, restore the default router pattern and confirm both URL forms are gone.
	api.DeleteEnvironment(t, project, branch)
	updateRouterPatternD(t, api, project, "")
	Request{URL: nginxHTTP}.ReturnCode(t, cfg.DeletedStatusCode)
	Request{URL: fmt.Sprintf("http://nginx-%s.%s.%s", DNSName(project), DNSName(branch), cfg.RouteSuffix)}.ReturnCode(t, cfg.DeletedStatusCode)
}
