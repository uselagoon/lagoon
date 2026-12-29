//go:build e2e

package e2e

import (
	"os"
	"testing"
)

// TestDeployTarget deploys an nginx site with deploy target configs and checks routing behaviour: insecure-traffic handling, redirects, HSTS headers and basic auth, before and after a second deploy changes the settings.
func TestDeployTarget(t *testing.T) {
	// Load settings and define the project and branch names.
	cfg := LoadConfig()
	api := NewClient(cfg)
	project := cfg.ProjectName("deploytarget")
	branch := "nginx"

	// Confirm an ssh-obtained token is accepted by the API.
	checkAPITokenA(t, cfg, api)

	// Create the project.
	repo := InitRepo(t, cfg, "nginx.git")
	api.AddProject(t, project, ProjectOpts{GitURL: repo.URL(), ProdEnv: "master"})

	// Register deploy target configs with different weights/branch patterns so the right one is chosen for the branch.
	addDeployTargetA(t, api, project, "false", "true", 3)
	addDeployTargetA(t, api, project, "nginx", "false", 2001)

	// Build the URLs and hostnames used by the request checks below.
	httpURL := cfg.RouteURL("nginx", project, branch)
	httpsURL := cfg.RouteURLHTTPS("nginx", project, branch)
	httpsHost := "nginx." + DNSName(project) + "." + DNSName(branch) + "." + cfg.RouteSuffixHTTPS
	basicAuthURL := cfg.RouteURL("nginx-basic-auth", project, branch)
	basicAuthHTTPSURL := cfg.RouteURLHTTPS("nginx-basic-auth", project, branch)
	basicAuthDisableURL := cfg.RouteURL("nginx-basic-auth-disable", project, branch)

	// Push the first version of the site and deploy it.
	repo = InitRepo(t, cfg, "nginx.git")
	repo.AddFilesAndPush(t, "nginx/first", branch)
	api.DeployBranch(t, project, branch, "")

	// Check first-deploy behaviour: insecure-allow/redirect/none handling, HSTS, redirect rules, and basic auth.
	Request{URL: httpURL}.ContentContains(t, "Hello World!")
	Request{URL: httpsURL, Host: httpsHost}.ContentContains(t, "Hello World!")
	Request{URL: httpURL, Host: "insecure-allow.com"}.ContentContains(t, "Hello World!")
	Request{URL: httpsURL, Host: "insecure-allow.com"}.ContentContains(t, "Hello World!")
	Request{URL: httpURL, Host: "insecure-redirect.com"}.Redirects(t, "https://insecure-redirect.com/?$")
	Request{URL: httpsURL, Host: "insecure-redirect.com"}.ContentContains(t, "Hello World!")
	if runSkipOnKubernetesD() {
		Request{URL: httpURL, Host: "insecure-none.com"}.ReturnCode(t, 503)
	}
	Request{URL: httpsURL, Host: "insecure-none.com"}.ContentContains(t, "Hello World!")
	Request{URL: httpsURL, Host: "moving-route.com"}.ContentContains(t, "Hello World!")
	Request{URL: httpsURL, Host: "hsts-header.com"}.HeaderEquals(t, "Strict-Transport-Security", "max-age=15768000")
	Request{URL: httpsURL, Host: "hsts-header-null.com"}.HeaderAbsent(t, "Strict-Transport-Security")
	Request{URL: httpURL + "/redirect-no-preserve/should/be/missing?arg1"}.Redirects(t, "foo.com$")
	Request{URL: httpURL + "/redirect-preserve/should/be/existing?arg1"}.Redirects(t, "foo.com/redirect-preserve/should/be/existing\\?arg1$")
	Request{URL: httpURL + "/redirect-preserve-uri-only/should/be/existing?should-be-gone"}.Redirects(t, "foo.com/redirect-preserve-uri-only/should/be/existing$")
	Request{URL: httpURL + "/redirect-strip-args-handling/should/be/existing?arg1"}.Redirects(t, "foo.com/should/be/existing\\?arg1$")
	Request{URL: basicAuthURL}.ReturnCode(t, 401)
	Request{URL: basicAuthURL, User: "username", Password: "password"}.ContentContains(t, "Hello World!")
	Request{URL: basicAuthDisableURL}.ContentContains(t, "Hello World!")
	Request{URL: basicAuthHTTPSURL, Host: "nginx-basic-auth.com", User: "username", Password: "password"}.ContentContains(t, "Hello World!")

	// Push the second version, which flips the settings, and redeploy.
	repo.AddFilesAndPush(t, "nginx/second", branch)
	api.DeployBranch(t, project, branch, "")

	// Expected redirect target for plain HTTP requests.
	httpsRedirect := "https://nginx." + DNSName(project) + "." + DNSName(branch) + "." + os.Getenv("ROUTE_SUFFIX_HTTPS")
	// After the second deploy the behaviours are reversed: HTTP now redirects, insecure-allow is blocked, insecure-none works, HSTS header and basic auth settings move.
	Request{URL: httpURL}.Redirects(t, httpsRedirect)
	Request{URL: httpURL}.Redirects(t, httpsRedirect)
	if runSkipOnKubernetesD() {
		Request{URL: httpURL, Host: "insecure-allow.com"}.ReturnCode(t, 503)
	}
	Request{URL: httpURL, Host: "insecure-redirect.com"}.Redirects(t, "https://insecure-redirect.com/?$")
	Request{URL: httpURL, Host: "insecure-none.com"}.ContentContains(t, "Hello World!")
	Request{URL: basicAuthHTTPSURL, Host: "moving-route.com"}.ReturnCode(t, 401)
	Request{URL: httpsURL, Host: "hsts-header-null.com"}.HeaderEquals(t, "Strict-Transport-Security", "max-age=15768000")
	Request{URL: httpsURL, Host: "hsts-header.com"}.HeaderAbsent(t, "Strict-Transport-Security")

	// Delete the environment and confirm the site is gone.
	api.DeleteEnvironment(t, project, branch)
	Request{URL: httpURL}.ReturnCode(t, cfg.DeletedStatusCode)
}
