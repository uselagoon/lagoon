//go:build e2e

package e2e

import "testing"

// TestGitlab drives the GitLab webhook flows: skipped deployments, slash branches and
// the merge request (pull request) lifecycle.
func TestGitlab(t *testing.T) {
	// Load settings and set up the shared GitLab flow helper.
	cfg := LoadConfig()
	api := NewClient(cfg)
	project := cfg.ProjectName("gitlab")
	flow := scmFlowC{provider: "gitlab", project: project, repoName: "gitlab.git"}

	// Create the project that the webhook payloads target.
	repo := InitRepo(t, cfg, flow.repoName)
	api.AddProject(t, project, ProjectOpts{GitURL: repo.URL()})

	// Commits flagged to skip deployment must not trigger a build.
	t.Run("skip deployment", func(t *testing.T) {
		flow.skipC(t, cfg, api, "skip")
	})

	// Branch names containing slashes must deploy and delete via webhooks.
	t.Run("slash branch", func(t *testing.T) {
		flow.branchC(t, cfg, api, "gitlab/slash/branch", false, true)
	})

	// MR open, update and close; GitLab uses origin refs for the base sha.
	t.Run("pullrequest", func(t *testing.T) {
		prFlowC{
			scmFlowC:     flow,
			number:       1,
			openTitle:    "PR Title",
			updateTitle:  "PR Title - UPDATE",
			openExpect:   "PR Title",
			updateExpect: "PR Title - UPDATE",
			baseSHA:      func(string) string { return "origin/pullrequest_base" },
			closedNumber: 1,
			closedCommit: "00000",
			updateEvent:  "pullrequest-updated",
		}.runC(t, cfg)
	})
}
