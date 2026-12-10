//go:build e2e

package e2e

import "testing"

// TestSSHLegacy checks the legacy ssh grant token and remote shell access into a deployed
// environment, then deletes the environment.
func TestSSHLegacy(t *testing.T) {
	// Load config and derive project, branch, route and ssh user names.
	cfg := LoadConfig()
	api := NewClient(cfg)
	project := cfg.ProjectName("ssh-legacy")
	branch := "remoteshell"
	url := cfg.RouteURL("node", project, branch)
	user := project + "-remoteshell"

	// Confirm the legacy ssh grant yields a token the API accepts.
	checkAPITokenLegacyB(t, cfg)

	// Create the test project.
	repo := InitRepo(t, cfg, "features.git")
	api.AddProject(t, project, ProjectOpts{GitURL: repo.URL()})

	// Push the node fixture and deploy the branch.
	repo = InitRepo(t, cfg, "features.git")
	head := repo.AddFilesAndPush(t, "node", branch)
	deployNamespaceB(t, api, project, branch, Namespace(project, branch))
	// Run env over ssh and check project, git sha and branch variables, with and without an explicit container.
	SSHCommand(t, user, cfg.SSHHost, cfg.SSHPort, "service=node env", "LAGOON_PROJECT="+project)
	SSHCommand(t, user, cfg.SSHHost, cfg.SSHPort, "service=node container=node env", "LAGOON_PROJECT="+project)
	SSHCommand(t, user, cfg.SSHHost, cfg.SSHPort, "service=node env", "LAGOON_GIT_SHA="+head)
	SSHCommand(t, user, cfg.SSHHost, cfg.SSHPort, "service=node env", "LAGOON_GIT_BRANCH="+branch)
	// Delete the environment and confirm the site is gone.
	deleteAndExpectGoneB(t, cfg, api, project, branch, url)
}
