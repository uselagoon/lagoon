//go:build e2e

package e2e

import "testing"

// TestGeneric deploys a branch via the API and checks that deploying a specific sha,
// then the latest head, then an older sha again each serve the expected commit.
func TestGeneric(t *testing.T) {
	// Load settings and derive project, branch and route.
	cfg := LoadConfig()
	api := NewClient(cfg)
	project := cfg.ProjectName("generic")
	branch := "generic-main"
	url := cfg.RouteURL("node", project, branch)

	// Create the project and its git repo.
	repo := InitRepo(t, cfg, "generic.git")
	api.AddProject(t, project, ProjectOpts{GitURL: repo.URL()})

	// Deploy the first commit and confirm it is served.
	head := repo.AddFilesAndPush(t, "node", branch)
	api.DeployBranch(t, project, branch, "")
	BranchDeployed(t, url, head, branch)

	// Add two commits so we have distinct shas to deploy.
	repo.EmptyCommitPush(t, branch)
	second := repo.Head
	repo.EmptyCommitPush(t, branch)
	third := repo.Head

	// Deploy an explicit older sha.
	api.DeployBranch(t, project, branch, second)
	BranchDeployed(t, url, second, branch)

	// An empty sha means latest head.
	api.DeployBranch(t, project, branch, "")
	BranchDeployed(t, url, third, branch)

	// Rolling back to an older sha must work too.
	api.DeployBranch(t, project, branch, second)
	BranchDeployed(t, url, second, branch)

	// Delete the environment and confirm the site disappears.
	api.DeleteEnvironment(t, project, branch)
	Request{URL: url}.ReturnCode(t, cfg.DeletedStatusCode)
}
