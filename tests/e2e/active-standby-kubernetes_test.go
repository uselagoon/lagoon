//go:build e2e

package e2e

import "testing"

// TestActiveStandby verifies the active/standby route switch: two environments serve their own content, then the moving routes are swapped and each environment is deleted.
func TestActiveStandby(t *testing.T) {
	// Load settings, build an API client and pick the prod and standby branch names.
	cfg := LoadConfig()
	api := NewClient(cfg)
	project := cfg.ProjectName("active-standby")
	prod, standby := "master-a", "master-b"

	// Confirm an ssh-obtained token is accepted by the API.
	checkAPITokenA(t, cfg, api)

	// Create the project with both a production and a standby environment configured.
	repo := InitRepo(t, cfg, "active-standby.git")
	api.AddProject(t, project, ProjectOpts{GitURL: repo.URL(), ProdEnv: prod, StandbyEnv: standby})

	// Deploy the production branch with the first version of the site.
	repo = InitRepo(t, cfg, "active-standby.git")
	repo.AddFilesAndPush(t, "active-standby/first", prod)
	api.DeployBranch(t, project, prod, "")

	// Deploy the standby branch with different content so the two can be told apart.
	repo.AddFilesAndPush(t, "active-standby/second", standby)
	api.DeployBranch(t, project, standby, "")

	// Build the plain and HTTPS URLs for both environments, used for the content checks.
	prodURL := cfg.RouteURL("nginx", project, prod)
	standbyURL := cfg.RouteURL("nginx", project, standby)
	prodHTTPS := cfg.RouteURLHTTPS("nginx", project, prod)
	standbyHTTPS := cfg.RouteURLHTTPS("nginx", project, standby)

	// Before the switch each environment serves its own content, and each moving route points at its own environment.
	Request{URL: prodURL}.ContentContains(t, "Hello World!")
	Request{URL: standbyURL}.ContentContains(t, "Standby Hello World!")
	Request{URL: prodHTTPS, Host: "active-moving-route.com"}.ContentContains(t, "Hello World!")
	Request{URL: standbyHTTPS, Host: "standby-moving-route.com"}.ContentContains(t, "Standby Hello World!")

	// Trigger the active/standby switch through the API.
	switchActiveStandbyA(t, api, project, prod, standby)

	// After the switch the direct URLs are unchanged but the moving routes now point at the opposite environment.
	Request{URL: prodURL}.ContentContains(t, "Hello World!")
	Request{URL: standbyURL}.ContentContains(t, "Standby Hello World!")
	Request{URL: prodHTTPS, Host: "active-moving-route.com"}.ContentContains(t, "Standby Hello World!")
	Request{URL: standbyHTTPS, Host: "standby-moving-route.com"}.ContentContains(t, "Hello World!")

	// Delete both environments and confirm their sites are gone.
	api.DeleteEnvironment(t, project, prod)
	Request{URL: prodURL}.ReturnCode(t, 404)

	api.DeleteEnvironment(t, project, standby)
	Request{URL: standbyURL}.ReturnCode(t, 404)
}
