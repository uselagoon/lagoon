//go:build e2e

package e2e

import "testing"

// TestTasks deploys a project, registers and invokes an advanced command task, and checks
// the task's output shows up on the site.
func TestTasks(t *testing.T) {
	// Load config and derive names and URLs.
	cfg := LoadConfig()
	api := NewClient(cfg)
	project := cfg.ProjectName("tasks")
	branch := "tasks"
	url := cfg.RouteURL("node", project, branch)
	openshiftProject := project + "-" + branch

	// Create the test project.
	repo := InitRepo(t, cfg, "tasks.git")
	api.AddProject(t, project, ProjectOpts{GitURL: repo.URL()})

	// Deploy the branch and confirm the placeholder text is served.
	repo.AddFilesAndPush(t, "tasks", branch)
	api.DeployBranch(t, project, branch, "")
	Request{URL: url}.ContentContains(t, "TO BE REPLACED")

	// Register a command task that writes an env var to a file served by the site.
	token := api.UserToken(t)
	envID := environmentIDD(t, api, token, openshiftProject)
	taskID := registerCommandTaskD(t, api, envID, "testing-echo-tasks-"+randomNumberD(), "echo $ENV_VAR_TEXT_STRING > /app/files/testoutput.txt")
	if taskID == "" {
		t.Fatal("no task id")
	}
	// Invoke the task with a replacement value.
	invokeTaskD(t, api, token, envID, taskID, "ENV_VAR_TEXT_STRING", "REPLACED BY TASK")

	// Verify the site now serves the task's output.
	Request{URL: url}.ContentContains(t, "REPLACED BY TASK")

	// Delete the environment and wait for it to go away.
	api.DeleteEnvironment(t, project, branch)
	Request{URL: url}.ReturnCode(t, cfg.DeletedStatusCode)
}
