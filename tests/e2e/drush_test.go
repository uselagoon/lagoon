//go:build e2e

package e2e

import (
	"fmt"
	"testing"
)

// TestDrush deploys Drupal environments and exercises drush through the ssh portal: aliases, config changes, sql-sync between environments, and a branch name containing a slash.
func TestDrush(t *testing.T) {
	// Load settings and compute the ssh user for the first environment.
	cfg := LoadConfig()
	api := NewClient(cfg)
	project := cfg.ProjectName("drush-la")
	user := project + "-drush-first"

	// Create the project.
	repo := InitRepo(t, cfg, "drush.git")
	api.AddProject(t, project, ProjectOpts{GitURL: repo.URL()})

	// Deploy two Drupal environments from separate branches.
	firstHead := repo.AddFilesAndPush(t, "drupal-base", "drush-first")
	api.DeployBranch(t, project, "drush-first", "")

	secondHead := repo.AddFilesAndPush(t, "drupal-base", "drush-second")
	api.DeployBranch(t, project, "drush-second", "")

	// Each site must report its own git sha and branch, proving the right code was deployed.
	for _, c := range []struct{ branch, head string }{{"drush-first", firstHead}, {"drush-second", secondHead}} {
		req := Request{URL: cfg.RouteURL("nginx", project, c.branch)}
		req.ContentContains(t, "LAGOON_GIT_SHA="+c.head)
		req.ContentContains(t, "LAGOON_GIT_BRANCH="+c.branch)
		req.ContentContains(t, "LAGOON_GIT_SHA="+c.head)
		req.ContentContains(t, "LAGOON_GIT_BRANCH="+c.branch)
	}

	// Helper to run a command over the ssh portal as the current user and check its output.
	ssh := func(command, expected string) {
		t.Helper()
		SSHCommand(t, user, cfg.SSHPortalHost, cfg.SSHPortalPort, command, expected)
	}
	// The cli container is the default target; a service/container selection reaches the php container.
	ssh("env", "LAGOON=cli-drupal")
	ssh("service=nginx container=php env", "LAGOON=php")
	// Drush should list the aliases of the project environments.
	ssh("drush la", "@lagoon."+project+"-drush-second")

	// Change the site name on the second environment and verify it via drush and over HTTP.
	random := randomNumberD()
	ssh(fmt.Sprintf(`drush @lagoon.%s-drush-second -y cset system.site name "CHANGED-%s"`, project, random), "")
	ssh(fmt.Sprintf("drush @lagoon.%s-drush-second -y cget system.site name", project), "CHANGED-"+random)
	Request{URL: cfg.RouteURL("nginx", project, "drush-second")}.ContentContains(t, "CHANGED-"+random)
	// Sync the database from the second environment to the first and confirm the change arrived.
	ssh(fmt.Sprintf("drush -y sql-sync @lagoon.%s-drush-second @self", project), "")
	ssh("drush -y cget system.site name", "CHANGED-"+random)
	Request{URL: cfg.RouteURL("nginx", project, "drush-first")}.ContentContains(t, "CHANGED-"+random)

	// Delete both environments and confirm their sites are gone.
	api.DeleteEnvironment(t, project, "drush-first")
	api.DeleteEnvironment(t, project, "drush-second")
	Request{URL: cfg.RouteURL("nginx", project, "drush-first")}.ReturnCode(t, cfg.DeletedStatusCode)
	Request{URL: cfg.RouteURL("nginx", project, "drush-second")}.ReturnCode(t, cfg.DeletedStatusCode)

	// Deploy a branch with a slash and verify its sha and branch.
	thirdHead := repo.AddFilesAndPush(t, "drupal-base", "foo/bar")
	api.DeployBranch(t, project, "foo/bar", "")
	req := Request{URL: cfg.RouteURL("nginx", project, "foo/bar")}
	req.ContentContains(t, "LAGOON_GIT_SHA="+thirdHead)
	req.ContentContains(t, "LAGOON_GIT_BRANCH=foo/bar")
	req.ContentContains(t, "LAGOON_GIT_SHA="+thirdHead)
	req.ContentContains(t, "LAGOON_GIT_BRANCH=foo/bar")

	// Switch to the ssh user for the slash branch (slashes become dashes) and run drush ssh against it.
	user = project + "-foo-bar"
	ssh(fmt.Sprintf("drush @lagoon.%s-foo-bar ssh echo zzyzx", project), "zzyzx")

	// Delete the environment and confirm the site is gone.
	api.DeleteEnvironment(t, project, "foo/bar")
	Request{URL: cfg.RouteURL("nginx", project, "foo/bar")}.ReturnCode(t, cfg.DeletedStatusCode)
}
