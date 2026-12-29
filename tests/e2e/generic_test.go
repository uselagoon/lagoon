//go:build e2e

package e2e

import "testing"

// TestGeneric deploys the user-supplied project in files/generic via the API, using a specific sha,
// then the latest head, then an older sha again, and expects each deploy to complete.
func TestGeneric(t *testing.T) {
	// Load settings and derive project and branch.
	cfg := LoadConfig()
	api := NewClient(cfg)
	project := cfg.ProjectName("generic")
	branch := "generic-main"

	// Create the project and its git repo.
	repo := InitRepo(t, cfg, "generic.git")
	api.AddProject(t, project, ProjectOpts{GitURL: repo.URL()})

	// Deploy the first commit.
	repo.AddFilesAndPush(t, "generic", branch)
	api.DeployBranch(t, project, branch, "")

	// Add two commits so we have distinct shas to deploy.
	repo.EmptyCommitPush(t, branch)
	second := repo.Head
	repo.EmptyCommitPush(t, branch)

	// Deploy an explicit older sha.
	api.DeployBranch(t, project, branch, second)

	// An empty sha means latest head.
	api.DeployBranch(t, project, branch, "")

	// Rolling back to an older sha must work too.
	api.DeployBranch(t, project, branch, second)

	// Delete the environment.
	api.DeleteEnvironment(t, project, branch)
}
