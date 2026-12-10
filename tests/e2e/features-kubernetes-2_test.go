//go:build e2e

package e2e

import (
	"testing"
	"time"
)

// TestFeaturesKubernetes2 runs a set of independent feature sections: a repo shared by two projects, a project with a git subfolder, and cronjob handling.
func TestFeaturesKubernetes2(t *testing.T) {
	// Load settings and build an API client shared by all sections.
	cfg := LoadConfig()
	api := NewClient(cfg)

	// Confirm an ssh-obtained token is accepted by the API.
	checkAPITokenB(t, cfg, api)

	// Two projects using the same git repo and branch must deploy independently with their own routes and settings.
	sectionB(t, "multiproject", func(t *testing.T) {
		project1 := cfg.ProjectName("multiproject1")
		project2 := cfg.ProjectName("multiproject2")
		branch := "multiproject"
		// Both projects point at the same repository.
		repo := InitRepo(t, cfg, "multiproject.git")
		api.AddProject(t, project1, ProjectOpts{GitURL: repo.URL()})
		api.AddProject(t, project2, ProjectOpts{GitURL: repo.URL()})

		url1 := cfg.RouteURLHTTPS("node", project1, branch)
		url2 := cfg.RouteURLHTTPS("node", project2, branch)

		// Push once and deploy the branch in both projects.
		repo = InitRepo(t, cfg, "multiproject.git")
		head := repo.AddFilesAndPush(t, "features", branch)
		deployNamespaceB(t, api, project1, branch, project1+"-"+branch)
		deployNamespaceB(t, api, project2, branch, project2+"-"+branch)
		BranchDeployed(t, url1, head, branch)
		BranchDeployed(t, url2, head, branch)
		// Each project serves its own custom route, proving they do not interfere.
		Request{URL: url1, Host: "multiproject1.com"}.ContentContains(t, "LAGOON_ROUTE=https://multiproject1.com")
		Request{URL: url2, Host: "multiproject2.com"}.ContentContains(t, "LAGOON_ROUTE=https://multiproject2.com")
		// Delete both environments and confirm both sites are gone.
		api.DeleteEnvironment(t, project1, branch)
		api.DeleteEnvironment(t, project2, branch)
		Request{URL: "http://" + DNSName(project1) + "." + DNSName(branch) + "." + cfg.RouteSuffix}.ReturnCode(t, cfg.DeletedStatusCode)
		Request{URL: "http://" + DNSName(project2) + "." + DNSName(branch) + "." + cfg.RouteSuffix}.ReturnCode(t, cfg.DeletedStatusCode)
	})

	// A project configured with a subfolder must deploy the Lagoon configuration found in that subfolder.
	sectionB(t, "subfolder", func(t *testing.T) {
		project := cfg.ProjectName("features-subfolder")
		branch := "subfolder"
		url := cfg.RouteURL("node", project, branch)
		repo := InitRepo(t, cfg, "features-subfolder.git")
		api.AddProject(t, project, ProjectOpts{GitURL: repo.URL(), Subfolder: "subfolder1/subfolder2"})

		repo = InitRepo(t, cfg, "features-subfolder.git")
		head := repo.AddFilesAndPush(t, "features-subfolder", branch)
		deployNamespaceB(t, api, project, branch, Namespace(project, branch))
		BranchDeployed(t, url, head, branch)
		deleteAndExpectGoneB(t, cfg, api, project, branch, url)
	})

	// Cronjobs defined in .lagoon.yml must run, and be removed when the config no longer defines them.
	sectionB(t, "cronjobs", func(t *testing.T) {
		project := cfg.ProjectName("features-cronjobs")
		branch := "branch/cronjob"
		url := cfg.RouteURL("node", project, branch)
		repo := InitRepo(t, cfg, "features-cronjobs.git")
		api.AddProject(t, project, ProjectOpts{GitURL: repo.URL()})

		repo = InitRepo(t, cfg, "features-cronjobs.git")
		repo.AddFilesAndPush(t, "features", branch)
		deployNamespaceB(t, api, project, branch, Namespace(project, branch))
		// Every configured cronjob variant should have written its marker to the site.
		for _, c := range []string{"CRONJOB_PWD_/app", "CRONJOB_SINGLE", "CRONJOB_MULTIPLE", "CRONJOB_STAR1", "CRONJOB_H1", "CRONJOB_NATIVE"} {
			Request{URL: url}.ContentContains(t, c)
		}

		// Replace .lagoon.yml with a version without cronjobs and redeploy.
		repo.Checkout(t, branch)
		repo.CopyFiles(t, "features")
		repo.Overwrite(t, ".lagoon-no-cronjobs.yml", ".lagoon.yml")
		repo.CommitPush(t, branch)
		deployNamespaceB(t, api, project, branch, Namespace(project, branch))
		// Wait long enough for stale cronjobs to have run if they still existed.
		time.Sleep(60 * time.Second)
		// The timestamp must be old, showing the cronjob no longer runs.
		Request{URL: url + "/ts"}.TimestampOlderThan(t, 90)
		// Delete the environment and confirm the site is gone.
		deleteAndExpectGoneB(t, cfg, api, project, branch, url)
	})
}
