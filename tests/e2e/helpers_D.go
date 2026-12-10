//go:build e2e

package e2e

import (
	"encoding/json"
	"fmt"
	"os"
	"strconv"
	"strings"
	"testing"
	"time"
)

// runSkipOnKubernetesD reports whether tests normally skipped on kubernetes were explicitly enabled.
func runSkipOnKubernetesD() bool {
	return os.Getenv("E2E_RUN_SKIP_ON_KUBERNETES") != ""
}

// hostRouteURLD builds a host-style route URL (prefix.project.branch.suffix) for the http or https suffix.
func hostRouteURLD(cfg Config, prefix, project, branch string, https bool) string {
	if https {
		return fmt.Sprintf("https://%s.%s.%s.%s", prefix, DNSName(project), DNSName(branch), cfg.RouteSuffixHTTPS)
	}
	return fmt.Sprintf("http://%s.%s.%s.%s", prefix, DNSName(project), DNSName(branch), cfg.RouteSuffix)
}

// routerPatternURLD builds a route URL in the dashed router pattern form (service-project-branch.suffix).
func routerPatternURLD(cfg Config, service, project, branch string, https bool) string {
	if https {
		return fmt.Sprintf("https://%s-%s-%s.%s", service, DNSName(project), DNSName(branch), cfg.RouteSuffixHTTPS)
	}
	return fmt.Sprintf("http://%s-%s-%s.%s", service, DNSName(project), DNSName(branch), cfg.RouteSuffix)
}

// addEnvVariableD adds an environment scoped variable as admin and fails if the API does not echo it back.
func addEnvVariableD(t *testing.T, c *Client, project, branch, name, value, scope string) {
	t.Helper()
	data := c.AdminQuery(t, "add-environment-variable", Vars{
		"project": project, "branch": branch, "envName": name, "envValue": value, "envScope": scope,
	})
	if String(data, "addOrUpdateEnvVariableByName", "name") == "" {
		t.Fatalf("error adding environment variable: %v", data)
	}
}

// deleteEnvVariableD deletes an environment variable, tolerating one that does not exist.
func deleteEnvVariableD(t *testing.T, c *Client, project, branch, name string) {
	t.Helper()
	_, err := c.GraphQLErr(c.UserToken(t), RenderGQL(t, "delete-environment-variable", Vars{
		"project": project, "branch": branch, "envName": name,
	}))
	if err != nil && !strings.Contains(err.Error(), "doesn't exist") {
		t.Fatalf("error deleting environment variable: %v", err)
	}
}

// deleteIngressD removes an ingress, ignoring errors, to force it to be recreated.
func deleteIngressD(namespace, ingress string) {
	_, _ = Kubectl("-n", namespace, "delete", "ingress", ingress)
}

// updateRouterPatternD sets a project's router pattern, which controls generated route hostnames.
func updateRouterPatternD(t *testing.T, c *Client, project, pattern string) {
	t.Helper()
	data := c.GraphQL(t, c.AdminToken(t), fmt.Sprintf(`query { projectByName(name: %q) { id name } }`, project))
	id := String(data, "projectByName", "id")
	if id == "" {
		t.Fatalf("project %s not found: %v", project, data)
	}
	c.AdminQuery(t, "update-project-routerpattern", Vars{"project_id": id, "routerpattern": pattern})
}

// expectDeploymentSourceD waits until the latest deployment has the given source user and type.
func expectDeploymentSourceD(t *testing.T, c *Client, namespace, user, typ string) {
	t.Helper()
	// Make sure a deployment exists before polling its source.
	c.LatestDeployment(t, namespace)
	Eventually(t, "deployment source "+user+"/"+typ, attempts(60), 10*time.Second, func() error {
		data, err := c.GraphQLErr(c.AdminToken(t), RenderGQL(t, "get-latest-deployment-source", Vars{"namespace": namespace}))
		if err != nil {
			return err
		}
		env, _ := data["environmentByKubernetesNamespaceName"].(map[string]any)
		deps, _ := env["deployments"].([]any)
		if len(deps) == 0 {
			return errf("no deployments")
		}
		dep, _ := deps[0].(map[string]any)
		if String(dep, "sourceUser") != user || String(dep, "sourceType") != typ {
			return errf("source %s/%s", String(dep, "sourceUser"), String(dep, "sourceType"))
		}
		return nil
	})
}

// namespaceLabelsD polls the namespace until each expected key=value label is present.
func namespaceLabelsD(t *testing.T, namespace string, expected []string) {
	t.Helper()
	for _, item := range expected {
		label, value, _ := strings.Cut(item, "=")
		Eventually(t, "namespace label "+item, attempts(30), 10*time.Second, func() error {
			out, err := Kubectl("get", "namespace", namespace, "-o", "json")
			if err != nil {
				return errf("%v: %s", err, out)
			}
			var ns struct {
				Metadata struct {
					Labels map[string]string `json:"labels"`
				} `json:"metadata"`
			}
			if err := json.Unmarshal([]byte(out), &ns); err != nil {
				return err
			}
			if got, ok := ns.Metadata.Labels[label]; !ok || got != value {
				return errf("label %s = %q, want %q", label, got, value)
			}
			return nil
		})
	}
}

// environmentIDD looks up an environment id by its openshift project name.
func environmentIDD(t *testing.T, c *Client, token, openshiftProject string) string {
	t.Helper()
	data := c.GraphQL(t, token, fmt.Sprintf(`query { environmentByOpenshiftProjectName(openshiftProjectName: %q) { id } }`, openshiftProject))
	id := String(data, "environmentByOpenshiftProjectName", "id")
	if id == "" {
		t.Fatalf("environment %s not found: %v", openshiftProject, data)
	}
	return id
}

// registerCommandTaskD registers an advanced command task taking one string argument and returns its id,
// retrying because the API may not be ready right after a deploy.
func registerCommandTaskD(t *testing.T, c *Client, envID, name, command string) string {
	t.Helper()
	query := fmt.Sprintf(`mutation { addAdvancedTaskDefinition(input: {environment: %s, name: %s, type: COMMAND, description: "echos to file", service: "node", advancedTaskDefinitionArguments: [{name: "ENV_VAR_TEXT_STRING", type: STRING}], command: %s}) { ... on AdvancedTaskDefinitionCommand { id } } }`,
		envID, strconv.Quote(name), strconv.Quote(command))
	var lastErr error
	for attempt := 0; attempt < 4; attempt++ {
		if attempt > 0 {
			time.Sleep(10 * time.Second)
		}
		data, err := c.GraphQLErr(c.AdminToken(t), query)
		if err == nil {
			if id := String(data, "addAdvancedTaskDefinition", "id"); id != "" {
				return id
			}
			err = errf("no task id in %v", data)
		}
		lastErr = err
		t.Logf("register task failed, retrying: %v", err)
	}
	t.Fatalf("ended after 3 retries: %v", lastErr)
	return ""
}

// invokeTaskD runs a registered task with one argument value and returns the task id.
func invokeTaskD(t *testing.T, c *Client, token, envID, taskID, argName, argValue string) string {
	t.Helper()
	query := fmt.Sprintf(`mutation { invokeRegisteredTask(environment: %s, advancedTaskDefinition: %s, argumentValues: [{advancedTaskDefinitionArgumentName: %s, value: %s}]) { id } }`,
		envID, taskID, strconv.Quote(argName), strconv.Quote(argValue))
	data := c.GraphQL(t, token, query)
	return String(data, "invokeRegisteredTask", "id")
}

// projectHasD fails unless the query result contains an item with the given name, in a top-level list or a nested one.
func projectHasD(t *testing.T, c *Client, query, root, listKey, name string) {
	t.Helper()
	data := c.GraphQL(t, c.AdminToken(t), query)
	var list []any
	if listKey == "" {
		list, _ = data[root].([]any)
	} else {
		m, _ := data[root].(map[string]any)
		list, _ = m[listKey].([]any)
	}
	for _, item := range list {
		if String(item, "name") == name {
			return
		}
	}
	t.Fatalf("%s %q not found in %v", root, name, data)
}

// randomNumberD returns a time based number string to make names unique.
func randomNumberD() string {
	return strconv.FormatInt(time.Now().UnixNano()%99999999, 10)
}

// deployBranchSuiteD is the shared scenario for simple branch deploys: deploy, redeploy older and newer
// shas, then delete.
func deployBranchSuiteD(t *testing.T, suite, files, branch string) {
	t.Helper()
	cfg := LoadConfig()
	api := NewClient(cfg)
	project := cfg.ProjectName(suite)
	url := cfg.RouteURL(files, project, branch)

	// Create the project.
	repo := InitRepo(t, cfg, suite+".git")
	api.AddProject(t, project, ProjectOpts{GitURL: repo.URL()})

	// Push the fixture and deploy the latest commit.
	head := repo.AddFilesAndPush(t, files, branch)
	api.DeployBranch(t, project, branch, "")
	BranchDeployed(t, url, head, branch)

	// Add two commits so specific shas can be deployed.
	repo.EmptyCommitPush(t, branch)
	second := repo.Head
	repo.EmptyCommitPush(t, branch)
	third := repo.Head

	// Deploy a specific sha, then latest, then the older sha again to verify both directions.
	api.DeployBranch(t, project, branch, second)
	BranchDeployed(t, url, second, branch)

	api.DeployBranch(t, project, branch, "")
	BranchDeployed(t, url, third, branch)

	api.DeployBranch(t, project, branch, second)
	BranchDeployed(t, url, second, branch)

	// Delete the environment and wait for it to go away.
	api.DeleteEnvironment(t, project, branch)
	Request{URL: url}.ReturnCode(t, cfg.DeletedStatusCode)
}

// servicesSuiteD is the shared scenario for service tests: deploy, check namespace labels, then hit each
// service path and expect the safe branch variable in the reply, then delete.
func servicesSuiteD(t *testing.T, suite string, paths []string) {
	t.Helper()
	cfg := LoadConfig()
	api := NewClient(cfg)
	project := cfg.ProjectName(suite)
	branch := suite
	url := cfg.RouteURL("internal-services-test", project, branch)

	repo := InitRepo(t, cfg, suite+".git")
	api.AddProject(t, project, ProjectOpts{GitURL: repo.URL()})

	// Push the fixture and deploy it.
	repo.AddFilesAndPush(t, suite, branch)
	api.DeployBranch(t, project, branch, "")

	// Verify Lagoon labelled the namespace.
	namespaceLabelsD(t, project+"-"+branch, []string{
		"lagoon.sh/project=" + project,
		"lagoon.sh/environment=" + branch,
	})

	// Each service endpoint must respond with the deployed branch.
	for _, p := range paths {
		Request{URL: url + p}.ContentContains(t, "LAGOON_GIT_SAFE_BRANCH="+branch)
	}

	api.DeleteEnvironment(t, project, branch)
	Request{URL: url}.ReturnCode(t, cfg.DeletedStatusCode)
}
