//go:build e2e

package e2e

import (
	"strings"
	"testing"
	"time"
)

// ProjectOpts customises addProject.
type ProjectOpts struct {
	GitURL       string
	GitHTTPURL   string
	ProdEnv      string
	StandbyEnv   string
	Subfolder    string
	Organization bool
}

// AddProject creates the project (plus group and notifications) and registers cleanup.
func (c *Client) AddProject(t *testing.T, name string, opts ProjectOpts) {
	t.Helper()
	tmpl := "add-project"
	if opts.ProdEnv == "" {
		opts.ProdEnv = "master"
	}
	if opts.Organization {
		tmpl = "add-org-project"
	}
	// Remove a leftover project from an earlier aborted run so creation starts clean.
	c.DeleteProject(t, name)
	// Sub-steps such as adding a group or notification may report errors on reruns
	// (they already exist), so only the project creation itself is required to succeed.
	data, err := c.GraphQLErr(c.AdminToken(t), RenderGQL(t, tmpl, Vars{
		"project": name, "git_url": opts.GitURL, "git_http_url": opts.GitHTTPURL, "prodenv": opts.ProdEnv,
		"standbyenv": opts.StandbyEnv, "subfolder": opts.Subfolder,
	}))
	if data["CiAddProject"] == nil {
		t.Fatalf("add project %s: %v", name, err)
	}
	if err != nil {
		t.Logf("add project %s: ignoring non-fatal errors: %v", name, err)
	}
	t.Cleanup(func() { c.DeleteProject(t, name) })
}

// DeleteProject removes a project and any environments it still has, retrying while the API cleans up.
// A project that does not exist is not an error.
func (c *Client) DeleteProject(t *testing.T, name string) {
	t.Helper()
	Eventually(t, "delete project "+name, attempts(30), 10*time.Second, func() error {
		return c.removeProject(t, name)
	})
}

// removeProject makes one attempt at deleting a project. The API refuses to delete a project that has
// environments and removes those asynchronously, so it returns an error until they are gone.
func (c *Client) removeProject(t *testing.T, name string) error {
	t.Helper()
	token := c.AdminToken(t)
	data, err := c.GraphQLErr(token, RenderGQL(t, "get-project-environments", Vars{"project": name}))
	if err != nil {
		return err
	}
	project, ok := data["projectByName"].(map[string]any)
	if !ok {
		return nil
	}
	if envs, _ := project["environments"].([]any); len(envs) > 0 {
		for _, env := range envs {
			branch := String(env, "name")
			if _, err := c.GraphQLErr(token, RenderGQL(t, "delete-environment", Vars{"project": name, "branch": branch})); err != nil {
				t.Logf("delete environment %s/%s: %v", name, branch, err)
			}
		}
		return errf("waiting for %d environments to be removed", len(envs))
	}
	data, err = c.GraphQLErr(token, RenderGQL(t, "delete-project", Vars{"project": name}))
	if err != nil && data["CiDeleteProject"] == nil {
		return err
	}
	if String(data, "CiDeleteProject") != "success" {
		return errf("delete returned %v", data)
	}
	return nil
}

// ExpectEnvironmentRemoved polls until the API no longer lists the environment.
func (c *Client) ExpectEnvironmentRemoved(t *testing.T, project, branch string) {
	t.Helper()
	Eventually(t, "environment "+project+"/"+branch+" removed", attempts(30), 10*time.Second, func() error {
		data, err := c.GraphQLErr(c.AdminToken(t), RenderGQL(t, "get-project-environments", Vars{"project": project}))
		if err != nil {
			return err
		}
		p, ok := data["projectByName"].(map[string]any)
		if !ok {
			return errf("project %s not found: %v", project, data)
		}
		envs, _ := p["environments"].([]any)
		for _, env := range envs {
			if String(env, "name") == branch {
				return errf("environment still exists")
			}
		}
		return nil
	})
}

// DeployBranch runs deployEnvironmentBranch (optionally at sha) and waits for the build pod, retrying 3 times.
func (c *Client) DeployBranch(t *testing.T, project, branch, sha string) {
	t.Helper()
	tmpl, field := "deploy-no-sha", "deployEnvironmentBranch"
	if sha != "" {
		tmpl = "deploy-sha"
	}
	c.deployAndWait(t, tmpl, field, Namespace(project, branch), Vars{"project": project, "branch": branch, "sha": sha})
}

// DeployLatest runs deployEnvironmentLatest and waits for the build pod.
func (c *Client) DeployLatest(t *testing.T, project, branch string) {
	t.Helper()
	c.deployAndWait(t, "deploy-environment-latest", "deployEnvironmentLatest", Namespace(project, branch), Vars{"project": project, "branch": branch})
}

// PullRequest describes a pull request deployment.
type PullRequest struct {
	Number         int
	Title          string
	BaseBranch     string
	BaseCommitHash string
	Branch         string
	CommitHash     string
}

// DeployPullRequest runs deployEnvironmentPullrequest and waits for the build pod.
func (c *Client) DeployPullRequest(t *testing.T, project string, pr PullRequest) {
	t.Helper()
	c.deployAndWait(t, "deploy-pullrequest", "deployEnvironmentPullrequest", project+"-pr-"+itoa(pr.Number), Vars{
		"project": project, "git_pr_number": pr.Number, "git_pr_title": pr.Title,
		"git_base_branch": pr.BaseBranch, "git_base_commit_hash": pr.BaseCommitHash,
		"git_pr_branch": pr.Branch, "git_pr_commit_hash": pr.CommitHash,
	})
}

// Promote runs deployEnvironmentPromote and waits for the build pod.
func (c *Client) Promote(t *testing.T, project, source, target string) {
	t.Helper()
	c.deployAndWait(t, "promote", "deployEnvironmentPromote", project+"-"+target, Vars{
		"project": project, "source_environment": source, "promote_environment": target,
	})
}

func (c *Client) deployAndWait(t *testing.T, tmpl, field, namespace string, vars Vars) {
	t.Helper()
	var lastErr error
	for attempt := 0; attempt < 4; attempt++ {
		if attempt > 0 {
			t.Logf("retrying deploy (%d/3): %v", attempt, lastErr)
			time.Sleep(10 * time.Second)
		}
		data, err := c.GraphQLErr(c.UserToken(t), RenderGQL(t, tmpl, vars))
		if err != nil {
			lastErr = err
			continue
		}
		pod := String(data, field)
		if !strings.HasPrefix(pod, "lagoon-build") {
			lastErr = errf("unsuccessful deploy: %v", data)
			continue
		}
		if err := waitPodSucceeded(namespace, pod, 10*time.Minute); err != nil {
			lastErr = err
			continue
		}
		return
	}
	t.Fatalf("deploy failed after 3 retries: %v", lastErr)
}

// DeleteEnvironment removes an environment via the API.
func (c *Client) DeleteEnvironment(t *testing.T, project, branch string) {
	t.Helper()
	c.AdminQuery(t, "delete-environment", Vars{"project": project, "branch": branch})
}

// LatestDeployment fetches the latest deployment for a namespace, waiting until one exists.
func (c *Client) LatestDeployment(t *testing.T, namespace string) map[string]any {
	t.Helper()
	var dep map[string]any
	Eventually(t, "latest deployment for "+namespace, attempts(30), 10*time.Second, func() error {
		data, err := c.GraphQLErr(c.AdminToken(t), RenderGQL(t, "get-latest-deployment-status", Vars{"namespace": namespace}))
		if err != nil {
			return err
		}
		env, _ := data["environmentByKubernetesNamespaceName"].(map[string]any)
		deps, _ := env["deployments"].([]any)
		if len(deps) == 0 {
			return errf("no deployments yet")
		}
		dep, _ = deps[0].(map[string]any)
		return nil
	})
	return dep
}

// ExpectDeploymentStatus polls until the latest deployment reaches status.
func (c *Client) ExpectDeploymentStatus(t *testing.T, namespace, status string) {
	t.Helper()
	Eventually(t, "deployment status "+status, attempts(60), 10*time.Second, func() error {
		dep := c.LatestDeployment(t, namespace)
		if got := String(dep, "status"); got != status {
			return errf("status %q, want %q", got, status)
		}
		return nil
	})
}

// ExpectDeploymentSource asserts the latest deployment's source user and type.
func (c *Client) ExpectDeploymentSource(t *testing.T, namespace, user, typ string) {
	t.Helper()
	dep := c.LatestDeployment(t, namespace)
	if String(dep, "sourceUser") != user || String(dep, "sourceType") != typ {
		t.Fatalf("deployment source = %s/%s, want %s/%s", String(dep, "sourceUser"), String(dep, "sourceType"), user, typ)
	}
}
