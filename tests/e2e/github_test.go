//go:build e2e

package e2e

import "testing"

// TestGithub drives the GitHub webhook flows: slash branches, a branch that only deploys
// when its regex matches, pull request lifecycle with special characters in titles, and skipped deployments.
func TestGithub(t *testing.T) {
	// Load settings and set up the shared GitHub flow helper.
	cfg := LoadConfig()
	api := NewClient(cfg)
	project := cfg.ProjectName("github")
	flow := scmFlowC{provider: "github", project: project, repoName: "github.git"}

	// Create the project that the webhook payloads target.
	repo := InitRepo(t, cfg, flow.repoName)
	api.AddProject(t, project, ProjectOpts{GitURL: repo.URL()})

	// Branch names containing slashes must deploy and delete via webhooks.
	t.Run("slash branch", func(t *testing.T) {
		flow.branchC(t, cfg, api, "github/slash/branch", true, true)
	})

	// Deploy a branch whose name should match the project branch pattern, via push webhook.
	t.Run("picky branch", func(t *testing.T) {
		branch := "github/slash/banana"
		url := cfg.RouteURL("node", project, branch)
		repo := flow.newRepoC(t, cfg)
		head := repo.AddFilesAndPush(t, "node", branch)
		flow.pushC(t, repo, branch, head)
		BranchDeployed(t, url, head, branch)
		// Confirm the build completed, then delete via webhook and check it is gone.
		api.ExpectDeploymentStatus(t, Namespace(project, branch), "complete")
		flow.deleteC(t, repo, branch)
		Request{URL: url}.ReturnCode(t, cfg.DeletedStatusCode)
	})

	// PR open, update and close; titles contain quotes and brackets to test escaping.
	t.Run("pullrequest", func(t *testing.T) {
		prFlowC{
			scmFlowC:     flow,
			number:       1,
			openTitle:    `PR Title \"quoted\" & [special chars]`,
			updateTitle:  `PR Title \"quoted\" & [special chars] - UPDATE`,
			openExpect:   `PR Title "quoted" & \[special chars\]`,
			updateExpect: `PR Title "quoted" & \[special chars\] - UPDATE`,
			baseSHA:      func(base string) string { return base },
			closedNumber: 1,
			closedCommit: "00000",
			updateEvent:  "pullrequest-synchronize",
			checkSource:  "baxterthehacker",
		}.runC(t, cfg)
	})

	// Commits flagged to skip deployment must not trigger a build.
	t.Run("skip deployment", func(t *testing.T) {
		flow.skipC(t, cfg, api, "skip")
	})
}
