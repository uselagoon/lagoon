//go:build e2e

package e2e

import "testing"

// TestBitbucket runs the shared SCM webhook flows (slash branch, skipped deployment, pull request) using Bitbucket-style payloads against one project.
func TestBitbucket(t *testing.T) {
	// Load settings and describe the Bitbucket webhook flow for this project.
	cfg := LoadConfig()
	api := NewClient(cfg)
	project := cfg.ProjectName("bitbucket")
	flow := scmFlowC{provider: "bitbucket", project: project, repoName: "bitbucket.git"}

	// Create the project that all subtests share.
	repo := InitRepo(t, cfg, flow.repoName)
	api.AddProject(t, project, ProjectOpts{GitURL: repo.URL()})

	// A branch name containing slashes must deploy via the webhook.
	t.Run("slash branch", func(t *testing.T) {
		flow.branchC(t, cfg, api, "bitbucket/slash/branch", false, false)
	})

	// A push the project is told to skip must not trigger a deployment (sent as a GitHub provider payload).
	t.Run("skip deployment", func(t *testing.T) {
		github := flow
		github.provider = "github"
		github.skipC(t, cfg, api, "skip")
	})

	// Pull request open, update and close handling, with Bitbucket event names and SHA semantics.
	t.Run("pullrequest", func(t *testing.T) {
		prFlowC{
			scmFlowC:     flow,
			number:       2,
			openTitle:    "pr-2",
			updateTitle:  "PR Title - UPDATE",
			openExpect:   "new pull request",
			updateExpect: "PR Title - UPDATE",
			baseSHA:      func(base string) string { return base },
			closedNumber: 1,
			closedCommit: "00000",
			updateEvent:  "pullrequest-updated",
		}.runC(t, cfg)
	})
}
