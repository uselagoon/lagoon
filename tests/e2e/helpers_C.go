//go:build e2e

package e2e

import (
	"testing"
	"time"
)

// scmFlowC describes a git provider webhook flow: which provider, project and repo to use.
type scmFlowC struct {
	provider string
	project  string
	repoName string
}

// hookC builds the webhook payload for a branch push.
func (f scmFlowC) hookC(repo *Repo, branch, hash string) WebhookData {
	return WebhookData{Branch: branch, GitHashPush: hash, GitRepoSSHURL: repo.URL()}
}

// pushC sends a push webhook for the given branch and commit.
func (f scmFlowC) pushC(t *testing.T, repo *Repo, branch, hash string) {
	t.Helper()
	SendWebhook(t, LoadConfig(), f.provider, "push", f.hookC(repo, branch, hash))
}

// deleteC sends a branch deletion webhook.
func (f scmFlowC) deleteC(t *testing.T, repo *Repo, branch string) {
	t.Helper()
	SendWebhook(t, LoadConfig(), f.provider, "push-delete", f.hookC(repo, branch, ""))
}

// newRepoC initialises a fresh git repo for the flow.
func (f scmFlowC) newRepoC(t *testing.T, cfg Config) *Repo {
	t.Helper()
	return InitRepo(t, cfg, f.repoName)
}

// branchC runs the branch lifecycle via webhooks: deploy, delete, redeploy, new commit, skipped
// intermediate commit, then delete. Source and status checks are optional per provider.
func (f scmFlowC) branchC(t *testing.T, cfg Config, api *Client, branch string, checkSource, checkStatus bool) {
	t.Helper()
	url := cfg.RouteURL("node", f.project, branch)
	ns := Namespace(f.project, branch)
	repo := f.newRepoC(t, cfg)

	// First deploy: push and wait for the site, then check status and delete.
	first := repo.AddFilesAndPush(t, "node", branch)
	f.pushC(t, repo, branch, first)
	BranchDeployed(t, url, first, branch)
	api.ExpectDeploymentStatus(t, ns, "complete")
	f.deleteC(t, repo, branch)
	Request{URL: url}.ReturnCode(t, cfg.DeletedStatusCode)
	// The route can disappear before the environment does, so wait before pushing the branch again.
	api.ExpectEnvironmentRemoved(t, f.project, branch)

	// Second round: recreate the repo and deploy again.
	repo = f.newRepoC(t, cfg)
	first = repo.AddFilesAndPush(t, "node", branch)
	f.pushC(t, repo, branch, first)
	BranchDeployed(t, url, first, branch)

	// Push a new commit and verify it deploys.
	second := repo.EmptyCommitPush(t, branch)
	f.pushC(t, repo, branch, second)
	BranchDeployed(t, url, second, branch)
	// Checked once the new commit is live, so the latest deployment is not still the first one.
	if checkSource {
		api.ExpectDeploymentSource(t, ns, "Schnitzel", "WEBHOOK")
	}

	// Push two commits but only send a webhook for the first; it must deploy.
	third := repo.EmptyCommitPush(t, branch)
	repo.EmptyCommitPush(t, branch)
	f.pushC(t, repo, branch, third)
	BranchDeployed(t, url, third, branch)
	if checkStatus {
		api.ExpectDeploymentStatus(t, ns, "complete")
	}
	f.deleteC(t, repo, branch)
	Request{URL: url}.ReturnCode(t, cfg.DeletedStatusCode)
}

// skipC verifies a push carrying the skip deploy marker does not trigger a deployment.
func (f scmFlowC) skipC(t *testing.T, cfg Config, api *Client, branch string) {
	t.Helper()
	url := cfg.RouteURL("node", f.project, branch)
	repo := f.newRepoC(t, cfg)

	// Deploy a first commit as the baseline.
	first := repo.AddFilesAndPush(t, "node", branch)
	f.pushC(t, repo, branch, first)
	BranchDeployed(t, url, first, branch)

	// Send a skip webhook, wait, and confirm the old commit is still served.
	second := repo.EmptyCommitPush(t, branch)
	SendWebhook(t, cfg, f.provider, "push-skipdeploy", f.hookC(repo, branch, second))
	time.Sleep(60 * time.Second)
	BranchDeployed(t, url, first, branch)

	f.deleteC(t, repo, branch)
	Request{URL: url}.ReturnCode(t, cfg.DeletedStatusCode)
}

// prFlowC extends scmFlowC with the per-provider details of a pull request flow.
type prFlowC struct {
	scmFlowC
	number       int
	openTitle    string
	updateTitle  string
	openExpect   string
	updateExpect string
	baseSHA      func(base string) string
	closedNumber int
	closedCommit string
	updateEvent  string
	checkSource  string
}

// prChecksC asserts the deployed PR site reports the expected pull request build metadata.
func prChecksC(t *testing.T, url, baseBranch, baseSHA, headBranch, headSHA, title string) {
	t.Helper()
	req := Request{URL: url}
	req.ContentContains(t, "LAGOON_BUILD_TYPE_BUILDTIME=pullrequest")
	req.ContentContains(t, "LAGOON_PR_HEAD_BRANCH_BUILDTIME="+headBranch)
	req.ContentContains(t, "LAGOON_PR_HEAD_BRANCH="+headBranch)
	req.ContentContains(t, "LAGOON_PR_HEAD_SHA_BUILDTIME="+headSHA)
	req.ContentContains(t, "LAGOON_PR_BASE_BRANCH_BUILDTIME="+baseBranch)
	req.ContentContains(t, "LAGOON_PR_BASE_BRANCH="+baseBranch)
	req.ContentContains(t, "LAGOON_PR_BASE_SHA_BUILDTIME="+baseSHA)
	req.ContentContains(t, "LAGOON_PR_TITLE_BUILDTIME="+title)
	req.ContentContains(t, "LAGOON_PR_TITLE="+title)
}

// runC runs the PR lifecycle via webhooks: open, update, then close and confirm removal.
func (f prFlowC) runC(t *testing.T, cfg Config) {
	t.Helper()
	api := NewClient(cfg)
	url := cfg.RouteURL("node", f.project, "pr-"+itoa(f.number))
	repo := f.newRepoC(t, cfg)

	// Push base and PR branches.
	baseCommit := repo.AddFilesAndPush(t, "node", "pullrequest_base")
	prCommit := repo.EmptyCommitPush(t, "pullrequest_pr")

	// Open the PR and verify the deployment and its metadata.
	data := WebhookData{
		GitRepoSSHURL: repo.URL(), GitBaseBranch: "pullrequest_base", GitBaseCommit: baseCommit,
		GitPRBranch: "pullrequest_pr", GitPRCommit: prCommit, GitPRNumber: f.number, GitPRTitle: f.openTitle,
	}
	SendWebhook(t, cfg, f.provider, "pullrequest-opened", data)
	if f.checkSource != "" {
		api.ExpectDeploymentSource(t, Namespace(f.project, "pr-"+itoa(f.number)), f.checkSource, "WEBHOOK")
	}
	prChecksC(t, url, "pullrequest_base", f.baseSHA(baseCommit), "pullrequest_pr", prCommit, f.openExpect)

	// Update the PR with a new commit and title and verify the redeploy.
	second := repo.EmptyCommitPush(t, "pullrequest_pr")
	data.GitPRCommit = second
	data.GitPRTitle = f.updateTitle
	SendWebhook(t, cfg, f.provider, f.updateEvent, data)
	prChecksC(t, url, "pullrequest_base", f.baseSHA(baseCommit), "pullrequest_pr", second, f.updateExpect)

	// Close the PR and wait for its environment to be removed.
	closed := WebhookData{
		GitRepoSSHURL: repo.URL(), GitBaseBranch: "pullrequest_base", GitBaseCommit: f.closedCommit,
		GitPRBranch: "pullrequest_pr", GitPRCommit: f.closedCommit, GitPRNumber: f.closedNumber,
	}
	SendWebhook(t, cfg, f.provider, "pullrequest-closed", closed)
	Request{URL: url}.ReturnCode(t, cfg.DeletedStatusCode)
}
