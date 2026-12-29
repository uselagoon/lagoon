//go:build e2e

package e2e

import "testing"

// TestAPI exercises the Lagoon API deploy paths against a fresh project:
// pull request deploy/update/delete, branch deploy by sha, and promote.
func TestAPI(t *testing.T) {
	// Load connection settings from the environment and build an API client.
	cfg := LoadConfig()
	api := NewClient(cfg)
	project := cfg.ProjectName("api")

	// Confirm a token obtained over ssh is accepted by the API.
	checkAPITokenA(t, cfg, api)

	// Create the test project; it is deleted automatically on cleanup.
	repo := InitRepo(t, cfg, "api.git")
	api.AddProject(t, project, ProjectOpts{GitURL: repo.URL(), ProdEnv: "master"})

	// Push a base branch and a PR branch to the local git server.
	repo = InitRepo(t, cfg, "api.git")
	baseHead := repo.AddFilesAndPush(t, "node", "pullrequest_base")
	prHead := repo.EmptyCommitPush(t, "pullrequest_pr")
	prURL := cfg.RouteURL("node", project, "pr-1")
	prNamespace := Namespace(project, "pr-1")
	// Deploy PR #1 via the API and wait for the build to finish.
	api.DeployPullRequest(t, project, PullRequest{
		Number: 1, Title: "PR Title", BaseBranch: "pullrequest_base", BaseCommitHash: baseHead,
		Branch: "pullrequest_pr", CommitHash: prHead,
	})
	// The deployment must be attributed to the API user, and the site must serve the PR metadata.
	api.ExpectDeploymentSource(t, prNamespace, "ci-customer-user-rsa@example.com", "API")
	prChecksA(t, prURL, "pullrequest_base", baseHead, "pullrequest_pr", prHead, "PR Title")

	// Add a commit to the PR branch and redeploy with an updated title.
	prHead2 := repo.EmptyCommitPush(t, "pullrequest_pr")
	api.DeployPullRequest(t, project, PullRequest{
		Number: 1, Title: "PR Title - UPDATE", BaseBranch: "pullrequest_base", BaseCommitHash: baseHead,
		Branch: "pullrequest_pr", CommitHash: prHead2,
	})
	prChecksA(t, prURL, "pullrequest_base", baseHead, "pullrequest_pr", prHead2, "PR Title - UPDATE")

	// Delete the PR environment and wait for its site to go away.
	api.DeleteEnvironment(t, project, "pr-1")
	Request{URL: prURL}.ReturnCode(t, cfg.DeletedStatusCode)

	// Branch deploy: a branch name containing slashes must deploy cleanly.
	branch := "api/slash/branch"
	url := cfg.RouteURL("node", project, branch)
	repo = InitRepo(t, cfg, "api.git")
	head := repo.AddFilesAndPush(t, "node", branch)
	api.DeployBranch(t, project, branch, "")
	BranchDeployed(t, url, head, branch)

	// Add two more commits so deploys can target specific shas.
	repo.EmptyCommitPush(t, branch)
	second := repo.Head
	repo.EmptyCommitPush(t, branch)
	third := repo.Head

	// Deploy the second commit explicitly, even though a newer one exists.
	api.DeployBranch(t, project, branch, second)
	BranchDeployed(t, url, second, branch)

	// Deploy with no sha; the latest (third) commit should win.
	api.DeployBranch(t, project, branch, "")
	BranchDeployed(t, url, third, branch)

	// Redeploy the second commit after a branch-head deploy; the explicit sha must still be honoured.
	api.DeployBranch(t, project, branch, second)
	BranchDeployed(t, url, second, branch)

	// Clean up the branch environment and confirm it is gone.
	api.DeleteEnvironment(t, project, branch)
	Request{URL: url}.ReturnCode(t, cfg.DeletedStatusCode)

	// Promote: deploy a source environment, then promote it into a new target environment (served over https).
	source, target := "source", "target"
	sourceURL := cfg.RouteURLHTTPS("node", project, source)
	targetURL := cfg.RouteURLHTTPS("node", project, target)
	repo = InitRepo(t, cfg, "api.git")
	head = repo.AddFilesAndPush(t, "node", source)
	api.DeployBranch(t, project, source, "")
	BranchDeployed(t, sourceURL, head, source)

	// Promote and check the target serves the source commit.
	api.Promote(t, project, source, target)
	promotedDeployedA(t, targetURL, head, source)

	// Delete both environments and confirm their sites are gone.
	api.DeleteEnvironment(t, project, target)
	api.DeleteEnvironment(t, project, source)
	Request{URL: targetURL}.ReturnCode(t, cfg.DeletedStatusCode)
	Request{URL: sourceURL}.ReturnCode(t, cfg.DeletedStatusCode)
}
