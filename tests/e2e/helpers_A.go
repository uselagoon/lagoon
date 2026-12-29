//go:build e2e

package e2e

import (
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"
)

// checkAPITokenA fetches a token over ssh and verifies the API accepts it, proving the ssh token service works.
func checkAPITokenA(t *testing.T, cfg Config, api *Client) {
	t.Helper()
	// Obtain a token from the ssh token service.
	token := api.SSHGrant(t, cfg.SSHTokenHost, cfg.SSHTokenPort)
	// Call the API root with the token as a bearer credential.
	req, err := http.NewRequest(http.MethodGet, cfg.APIBaseURL, nil)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer "+token)
	resp, err := (&http.Client{Timeout: 60 * time.Second}).Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	// The API reports success in the body when the token is valid.
	body, _ := io.ReadAll(resp.Body)
	if !strings.Contains(string(body), "success") {
		t.Fatalf("api request to %s: body %q does not contain success", cfg.APIBaseURL, body)
	}
}

// projectIDA returns the API id of a project, needed by mutations that take a project id.
func projectIDA(t *testing.T, api *Client, project string) string {
	t.Helper()
	data := api.UserQuery(t, "get-project-id", Vars{"project": project})
	return String(data, "projectByName", "id")
}

// addDeployTargetA attaches a deploy target (cluster) to a project for the given branch and PR regexes.
func addDeployTargetA(t *testing.T, api *Client, project, branches, pullrequests string, target int) {
	t.Helper()
	id := projectIDA(t, api, project)
	api.UserQuery(t, "add-deploytarget", Vars{
		"project_id": id, "branches_regex": branches, "pullrequests_regex": pullrequests, "openshift_id": target,
	})
}

// addBranchEnvironmentA creates a development branch environment record without deploying it.
func addBranchEnvironmentA(t *testing.T, api *Client, project, name string) {
	t.Helper()
	id := projectIDA(t, api, project)
	api.UserQuery(t, "add-environment", Vars{
		"name": name, "project_id": id, "deployType": "BRANCH", "deployBaseRef": name, "environmentType": "DEVELOPMENT",
	})
}

// prChecksA asserts the deployed PR site reports the expected pull request build metadata.
func prChecksA(t *testing.T, url, baseBranch, baseSHA, headBranch, headSHA, title string) {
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

// promotedDeployedA asserts a promoted environment runs the source branch's sha and build branch.
func promotedDeployedA(t *testing.T, url, head, sourceBranch string) {
	t.Helper()
	req := Request{URL: url}
	req.ContentContains(t, "LAGOON_GIT_SHA="+head)
	req.ContentContains(t, "LAGOON_GIT_SHA_BUILDTIME="+head)
	req.ContentContains(t, "LAGOON_GIT_BRANCH_BUILDTIME="+sourceBranch)
}

// bulkEnvironmentsA renders the GraphQL list of environments for a bulk deploy input.
func bulkEnvironmentsA(project string, branches []string) string {
	items := make([]string, 0, len(branches))
	for _, b := range branches {
		items = append(items, fmt.Sprintf(`{environment:{name: "%s",project:{name: "%s"}}}`, b, project))
	}
	return "[" + strings.Join(items, "\n") + "]"
}

// waitBulkDeploymentA polls a bulk deployment until count deployments exist and all statuses satisfy ok.
func waitBulkDeploymentA(t *testing.T, api *Client, id string, count int, desc string, attempts int, ok func(status string) bool) {
	t.Helper()
	Eventually(t, desc, attempts, 10*time.Second, func() error {
		data, err := api.GraphQLErr(api.AdminToken(t), RenderGQL(t, "get-bulk-deployment", Vars{"bulk_deploy_id": id}))
		if err != nil {
			return err
		}
		deps, _ := data["deploymentsByBulkId"].([]any)
		if len(deps) < count {
			return errf("got %d deployments, want %d", len(deps), count)
		}
		for i := 0; i < count; i++ {
			status := String(deps[i], "status")
			if status == "" || !ok(status) {
				return errf("deployment %d status %q", i, status)
			}
		}
		return nil
	})
}

// switchActiveStandbyA triggers an active/standby route switch and waits for the task and the swap to finish.
func switchActiveStandbyA(t *testing.T, api *Client, project, prodBranch, standbyBranch string) {
	t.Helper()
	// Start the switch task.
	data := api.UserQuery(t, "switch-active-standby", Vars{"project": project})
	id := String(data, "switchActiveStandby", "id")
	var status string
	// Wait for the task to reach a terminal state.
	Eventually(t, "task "+id, 30, 10*time.Second, func() error {
		data, err := api.GraphQLErr(api.UserToken(t), RenderGQL(t, "get-task-by-id", Vars{"id": id}))
		if err != nil {
			return err
		}
		status = String(data, "taskById", "status")
		switch status {
		case "complete", "succeeded", "failed":
			return nil
		}
		return errf("task status %q", status)
	})
	// A failed route migration cannot lead to a valid swap, so stop here.
	if status == "failed" {
		t.Fatal("The route migration task failed for some reason")
	}
	// Confirm the production and standby environments were swapped.
	Eventually(t, "final migration status", 30, 10*time.Second, func() error {
		data, err := api.GraphQLErr(api.UserToken(t), RenderGQL(t, "get-project-production-environments", Vars{"project": project}))
		if err != nil {
			return err
		}
		if String(data, "projectByName", "productionEnvironment") == standbyBranch ||
			String(data, "projectByName", "standbyProductionEnvironment") == prodBranch {
			return nil
		}
		return errf("environments not switched: %v", data)
	})
}

// upperA upper-cases a string, for comparing against uppercased env values.
func upperA(s string) string { return strings.ToUpper(s) }
