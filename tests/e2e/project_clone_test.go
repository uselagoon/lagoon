//go:build e2e

package e2e

import (
	"testing"
	"time"
)

// TestProjectClone deploys a project, clones it to a new project, and verifies the copy
// has the site, data, groups and variables, then deletes both environments.
func TestProjectClone(t *testing.T) {
	// Load config, build the client and derive source and destination names and URLs.
	cfg := LoadConfig()
	api := NewClient(cfg)
	project := cfg.ProjectName("project-clone")
	destProject := "ci-project-clone-copy-" + cfg.ClusterType
	branch := "project-clone"
	srcURL := cfg.RouteURL("server", project, branch)
	destURL := cfg.RouteURL("server", destProject, branch)

	// Create the source project. A clone left by an earlier aborted run is removed now, and this run's on cleanup.
	api.DeleteProject(t, destProject)
	repo := InitRepo(t, cfg, "project-clone.git")
	api.AddProject(t, project, ProjectOpts{GitURL: repo.URL(), GitHTTPURL: repo.HTTPURL(), Organization: true})
	t.Cleanup(func() { api.DeleteProject(t, destProject) })

	// Deploy the source branch and confirm it serves and seeds its data.
	repo.AddFilesAndPush(t, branch, branch)
	api.DeployBranch(t, project, branch, "")
	Request{URL: srcURL}.ContentContains(t, "Hello World!")
	Request{URL: srcURL + "/seed"}.ContentContains(t, "done")

	// Add a project variable and an environment variable that the clone must carry over.
	api.AdminQuery(t, "add-project-variable", Vars{
		"project": project, "envName": "clone-project-var", "envValue": "clone-project-var-value", "envScope": "RUNTIME",
	})
	addEnvVariableD(t, api, project, branch, "clone-env-var", "clone-env-var-value", "RUNTIME")

	// Give the seeded data time to settle before cloning.
	time.Sleep(10 * time.Second)

	// Start the clone and make sure the API accepted it.
	data := api.AdminQuery(t, "clone-project", Vars{"project": project, "branch": branch, "destProject": destProject})
	if String(data, "cloneProject", "clone", "status") == "" {
		t.Fatalf("error creating project clone: %v", data)
	}
	// Poll until the clone reports COMPLETE.
	Eventually(t, "project clone complete", attempts(60), 10*time.Second, func() error {
		d, err := api.GraphQLErr(api.AdminToken(t), RenderGQL(t, "get-project-clone", Vars{"destProject": destProject}))
		if err != nil {
			return err
		}
		if got := String(d, "projectByName", "clone", "status"); got != "COMPLETE" {
			return errf("clone status %q", got)
		}
		return nil
	})

	// Verify the cloned site and its files, mysql and postgres data.
	Request{URL: destURL}.ContentContains(t, "Hello World!")
	Request{URL: destURL + "/files"}.ContentContains(t, "file")
	Request{URL: destURL + "/mysql"}.ContentContains(t, "mysql data")
	Request{URL: destURL + "/postgres"}.ContentContains(t, "postgres data")

	// Verify groups and variables were copied to the destination project.
	projectHasD(t, api, RenderGQL(t, "get-project-groups", Vars{"project": destProject}), "projectByName", "groups", "ci-org-group")
	projectHasD(t, api, RenderGQL(t, "get-project-vars", Vars{"project": destProject}), "projectByName", "envVariables", "clone-project-var")
	projectHasD(t, api, RenderGQL(t, "get-environment-vars", Vars{"project": destProject, "branch": branch}), "getEnvVariablesByProjectEnvironmentName", "", "clone-env-var")

	// Delete the destination environment and wait for it to go away.
	api.AdminQuery(t, "delete-dest-environment", Vars{"branch": branch, "destProject": destProject})
	Request{URL: destURL}.ReturnCode(t, cfg.DeletedStatusCode)

	// Delete the source environment and wait for it to go away.
	api.DeleteEnvironment(t, project, branch)
	Request{URL: srcURL}.ReturnCode(t, cfg.DeletedStatusCode)
}
