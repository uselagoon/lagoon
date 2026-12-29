//go:build e2e

package e2e

import (
	"testing"
	"time"
)

// TestBulkDeployment creates several environments, deploys them in one bulk deployment request and waits for every deployment to be created, start and complete before cleaning up.
func TestBulkDeployment(t *testing.T) {
	// Load settings and define the set of branches to deploy together.
	cfg := LoadConfig()
	api := NewClient(cfg)
	project := cfg.ProjectName("bulk")
	branches := []string{"bulk1", "bulk2", "bulk3", "bulk4", "bulk5", "bulk6"}

	// Confirm an ssh-obtained token is accepted by the API.
	checkAPITokenA(t, cfg, api)

	// Create the project.
	repo := InitRepo(t, cfg, "bulk.git")
	api.AddProject(t, project, ProjectOpts{GitURL: repo.URL(), ProdEnv: "master"})

	// Push one branch per environment to the git server.
	for _, b := range branches {
		repo = InitRepo(t, cfg, "bulk.git")
		repo.AddFilesAndPush(t, "bulk/"+b, b)
	}

	// Register each branch as an environment through the API so it can be bulk deployed.
	for _, b := range branches {
		addBranchEnvironmentA(t, api, project, b)
	}

	// Give the environments time to settle before requesting the bulk deployment.
	time.Sleep(30 * time.Second)

	// Request a single bulk deployment covering all environments and keep its id.
	data := api.AdminQuery(t, "deploy-bulk-deployment", Vars{
		"testname": "BULKDEPLOYMENT " + upperA(cfg.ClusterType), "environments": bulkEnvironmentsA(project, branches),
	})
	id := String(data, "bulkDeployEnvironmentLatest")

	// Poll the bulk deployment through its stages: created, running (no longer new), then complete.
	waitBulkDeploymentA(t, api, id, 6, "bulk deployments created", 30, func(string) bool { return true })
	waitBulkDeploymentA(t, api, id, 6, "bulk deployments running", 60, func(s string) bool { return s != "new" })
	waitBulkDeploymentA(t, api, id, 6, "bulk deployments complete", 60, func(s string) bool { return s == "complete" })

	// Delete every environment to clean up.
	api.DeleteEnvironment(t, project, "bulk1")
	api.DeleteEnvironment(t, project, "bulk2")
	// Deleting an already deleted environment is expected to fail; only log the error.
	if _, err := api.GraphQLErr(api.AdminToken(t), RenderGQL(t, "delete-environment", Vars{"project": project, "branch": "bulk2"})); err != nil {
		t.Logf("second delete of bulk2: %v", err)
	}
	api.DeleteEnvironment(t, project, "bulk3")
	api.DeleteEnvironment(t, project, "bulk4")
	api.DeleteEnvironment(t, project, "bulk5")
	api.DeleteEnvironment(t, project, "bulk6")
}
